/**
 * FR11: export, import and reset, all through one safe route.
 *
 * `executeScript` is not atomic and there is no BEGIN, but one statement is
 * atomic. So a file is first run in a scratch database. Only if it loads and is
 * a usable graph is that scratch graph written out as ONE statement that
 * replaces the saved graph. A bad file never touches the saved graph, and a
 * failed replace leaves it as it was.
 */
import { byId, FACTOR_KINDS, type Query, type Row } from '../core/model';
import type { EngineClient, ScratchSession } from '../engine/client';
import { EngineError } from '../engine/client';

export const IMPORT_TIMEOUT_MS = 30_000;
export const MAX_IMPORT_BYTES = 2_000_000;

export interface Counts {
  accounts: number;
  factors: number;
  paths: number;
  nodes: number;
  relationships: number;
}

export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

const NODES = 'MATCH (n) RETURN elementId(n) AS key, labels(n) AS labels, properties(n) AS props';
const RELATIONSHIPS =
  'MATCH (a)-[r]->(b) RETURN elementId(a) AS from, elementId(b) AS to, type(r) AS type, properties(r) AS props';

const name = (value: string): string =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(value) ? value : `\`${value.replace(/`/g, '``')}\``;

const ESCAPES: Record<string, string> = { '\\': '\\\\', "'": "\\'", '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** A property value as a Cypher literal. */
export function literal(value: unknown): string {
  if (typeof value === 'string') return `'${value.replace(/[\\'\n\r\t]/g, (c) => ESCAPES[c]!)}'`;
  if (typeof value === 'boolean' || value === null) return String(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) return `[${value.map(literal).join(', ')}]`;
  throw new Error(`cannot write the value ${JSON.stringify(value)} as Cypher`);
}

function properties(props: unknown): string {
  const entries = Object.entries((props ?? {}) as Row).sort(([a], [b]) =>
    // id and name first, so the file reads well.
    a === b ? 0 : a === 'id' ? -1 : b === 'id' ? 1 : a === 'name' ? -1 : b === 'name' ? 1 : byId(a, b),
  );
  return entries.length === 0 ? '' : ` {${entries.map(([k, v]) => `${name(k)}: ${literal(v)}`).join(', ')}}`;
}

/** The whole graph as one CREATE statement, or '' for an empty graph. */
export async function createStatement(q: Query): Promise<string> {
  const sortKey = (row: Row) => {
    const props = row.props as Row;
    return JSON.stringify([row.labels, props.id ?? null, props]);
  };
  const nodes = (await q(NODES)).sort((a, b) => byId(sortKey(a), sortKey(b)));
  if (nodes.length === 0) return '';
  const variable = new Map(nodes.map((n, i) => [String(n.key), `n${i}`]));
  const parts = nodes.map(
    (n) => `(${variable.get(String(n.key))}${(n.labels as string[]).map((l) => `:${name(l)}`).join('')}${properties(n.props)})`,
  );
  const index = (key: unknown) => Number(variable.get(String(key))!.slice(1));
  const relationships = (await q(RELATIONSHIPS)).sort(
    (a, b) => index(a.from) - index(b.from) || byId(String(a.type), String(b.type)) || index(a.to) - index(b.to),
  );
  for (const r of relationships) {
    parts.push(
      `(${variable.get(String(r.from))})-[:${name(String(r.type))}${properties(r.props)}]->(${variable.get(String(r.to))})`,
    );
  }
  return `CREATE ${parts.join(',\n  ')}`;
}

export async function exportScript(q: Query, date: Date): Promise<string> {
  const statement = await createStatement(q);
  return [
    `// Lockout graph, exported ${date.toISOString().slice(0, 10)}.`,
    '// Names, recovery methods and places. Load it with Data > Import.',
    statement === '' ? '// The graph is empty.' : `${statement};`,
    '',
  ].join('\n');
}

export async function countGraph(q: Query): Promise<Counts> {
  const one = async (cypher: string) => Number((await q(cypher))[0]?.n ?? 0);
  return {
    accounts: await one('MATCH (a:Account) RETURN count(a) AS n'),
    factors: await one('MATCH (f:Factor) RETURN count(f) AS n'),
    paths: await one('MATCH (p:RecoveryPath) RETURN count(p) AS n'),
    nodes: await one('MATCH (x) RETURN count(x) AS n'),
    relationships: await one('MATCH ()-[r]->() RETURN count(r) AS n'),
  };
}

/** Why the graph cannot be used, or null. The core needs accounts with unique ids. */
export async function graphProblem(q: Query): Promise<string | null> {
  const [{ n } = { n: 0 }] = await q('MATCH (a:Account) RETURN count(a) AS n');
  if (Number(n) === 0) return 'it holds no accounts';
  for (const label of ['Account', 'Factor', 'RecoveryPath']) {
    const ids = (await q(`MATCH (x:${label}) RETURN x.id AS id`)).map((r) => r.id);
    if (ids.some((id) => typeof id !== 'string' || id === '')) return `every ${label} needs a text id`;
    const seen = new Set<unknown>();
    for (const id of ids) {
      if (seen.has(id)) return `two ${label} nodes have the id "${String(id)}"`;
      seen.add(id);
    }
  }
  return null;
}

/**
 * Size caps for an import. The replace statement grows faster than linearly
 * (Node: 5k nodes 2.5 s, 15k nodes 22 s; at these caps 4.5 to 7.5 s, see
 * docs/semantics.md), and a replace that hits the 30 s
 * timeout would end the worker in the middle of a write, which is not verified
 * to be safe. These caps keep the replace far below the timeout.
 */
export const MAX_IMPORT_NODES = 5_000;
export const MAX_IMPORT_RELATIONSHIPS = 20_000;

/** The only properties the app reads; all are text. */
const ALLOWED_PROPERTIES: Record<string, readonly string[]> = {
  Account: ['id', 'name', 'role'],
  Factor: ['id', 'name', 'kind', 'location', 'role'],
  RecoveryPath: ['id'],
};

/**
 * Why the graph is not a Lockout graph, or null. Only the three labels, the
 * two relationship types in their one direction, and text properties the app
 * knows are accepted, so nothing else is ever saved in this browser.
 */
export async function shapeProblem(q: Query): Promise<string | null> {
  const nodes = await q('MATCH (x) RETURN labels(x) AS labels, properties(x) AS props');
  for (const { labels, props } of nodes) {
    const list = labels as string[];
    const allowed = list.length === 1 ? ALLOWED_PROPERTIES[list[0]!] : undefined;
    if (!allowed) return `it holds a node labelled ${list.join(':') || '(none)'}; only Account, Factor and RecoveryPath are allowed`;
    for (const [key, value] of Object.entries((props ?? {}) as Row)) {
      if (!allowed.includes(key)) return `a ${list[0]} has the property "${key}", which Lockout does not use`;
      if (typeof value !== 'string') return `the property "${key}" of a ${list[0]} must be text`;
    }
  }
  const [wrong] = await q(`MATCH (s)-[r]->(t)
WHERE NOT ((type(r) = 'HAS_PATH' AND s:Account AND t:RecoveryPath)
  OR (type(r) = 'NEEDS' AND s:RecoveryPath AND (t:Factor OR t:Account)))
RETURN type(r) AS type LIMIT 1`);
  if (wrong) return `it holds a ${String(wrong.type)} relationship that does not link an account to a path or a path to a need`;
  const [withProps] = await q('MATCH ()-[r]->() WHERE size(keys(r)) > 0 RETURN type(r) AS type LIMIT 1');
  if (withProps) return `a ${String(withProps.type)} relationship has properties, which Lockout does not use`;
  const [loose] = await q(
    'MATCH (p:RecoveryPath) WHERE COUNT { (:Account)-[:HAS_PATH]->(p) } <> 1 RETURN p.id AS id LIMIT 1',
  );
  if (loose) return `the path "${String(loose.id)}" must belong to exactly one account`;
  // Two equal needs would show twice in "Why locked" and be counted twice.
  const [twice] = await q(
    'MATCH (p:RecoveryPath)-[r:NEEDS]->(n) WITH p, n, count(r) AS c WHERE c > 1 RETURN p.id AS id LIMIT 1',
  );
  if (twice) return `the path "${String(twice.id)}" needs the same item twice`;
  // The editor can show only the known kinds; saving would overwrite another one.
  const [kind] = await q('MATCH (f:Factor) WHERE f.kind IS NOT NULL AND NOT f.kind IN $kinds RETURN f.kind AS kind LIMIT 1', {
    kinds: [...FACTOR_KINDS],
  });
  if (kind) return `a factor has the kind "${String(kind.kind)}", which Lockout does not know`;
  return null;
}

export interface PreparedImport {
  /** The one statement that replaces the saved graph. */
  statement: string;
  counts: Counts;
}

type Engine = Pick<EngineClient, 'openScratch' | 'execute'>;

const sessionQuery =
  (session: ScratchSession): Query =>
  async (cypher, params) =>
    (await session.execute(cypher, params)).rows;

/** Runs a script in a scratch database. Throws ImportError if it cannot replace the saved graph. */
export async function prepareImport(engine: Engine, script: string): Promise<PreparedImport> {
  const session = await engine.openScratch();
  try {
    try {
      await session.executeScript(script, IMPORT_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof EngineError && error.code === 'query') throw new ImportError(error.message);
      throw error;
    }
    const q = sessionQuery(session);
    const counts = await countGraph(q);
    if (counts.nodes > MAX_IMPORT_NODES || counts.relationships > MAX_IMPORT_RELATIONSHIPS) {
      throw new ImportError(
        `it holds ${counts.nodes} nodes and ${counts.relationships} relationships; ` +
          `the limit is ${MAX_IMPORT_NODES} and ${MAX_IMPORT_RELATIONSHIPS}`,
      );
    }
    const problem = (await graphProblem(q)) ?? (await shapeProblem(q));
    if (problem !== null) throw new ImportError(problem);
    let statement: string;
    try {
      statement = await createStatement(q);
    } catch (error) {
      // Not expected after shapeProblem, but a value Cypher cannot hold must still say "unchanged".
      throw new ImportError(error instanceof Error ? error.message : String(error));
    }
    return { statement, counts };
  } finally {
    await session.close();
  }
}

/** Replaces the saved graph in one atomic statement. */
export async function replaceGraph(engine: Engine, prepared: PreparedImport): Promise<void> {
  await engine.execute(
    `MATCH (x) DETACH DELETE x\nWITH count(*) AS removed\n${prepared.statement}`,
    undefined,
    IMPORT_TIMEOUT_MS,
  );
}
