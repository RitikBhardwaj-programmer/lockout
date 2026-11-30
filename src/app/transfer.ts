/**
 * FR11: export, import and reset, all through one safe route.
 *
 * `executeScript` is not atomic and there is no BEGIN, but one statement is
 * atomic. So a file is first run in a scratch database. Only if it loads and is
 * a usable graph is that scratch graph written out as ONE statement that
 * replaces the saved graph. A bad file never touches the saved graph, and a
 * failed replace leaves it as it was.
 */
import { byId, type Query, type Row } from '../core/model';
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
    const problem = await graphProblem(q);
    if (problem !== null) throw new ImportError(problem);
    return { statement: await createStatement(q), counts: await countGraph(q) };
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
