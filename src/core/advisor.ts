/**
 * FR7: the deterministic advisor. A candidate fix adds ONE new recovery path to
 * one locked account. Each candidate is scored by re-running runScenario in
 * Relate on a graph that holds the fix. Rules: docs/semantics.md.
 *
 * THE SAVED GRAPH IS NEVER WRITTEN TO. The advisor only reads it. It copies the
 * parts that decide recoverability into a SCRATCH database (a second, in-memory
 * RelateDb), and adds and removes the fix nodes only there. It refuses a scratch
 * database that is not empty, so the saved graph cannot be passed in by mistake.
 */
import { byId, type Query } from './model';
import { runScenario, type Scenario } from './scenarios';

/** Cheapest first: when two fixes score the same, the earlier kind is listed. */
export const FIX_KINDS = ['backup_codes', 'trusted_contact', 'second_email', 'hardware_key'] as const;
export type FixKind = (typeof FIX_KINDS)[number];

export const FIX_LABELS: Record<FixKind, string> = {
  backup_codes: 'Print backup codes and keep them in a second place',
  trusted_contact: 'Add a trusted contact',
  second_email: 'Add a second email as a recovery path, with its own backup codes in a second place',
  hardware_key: 'Register a spare hardware key and carry it',
};

export const SECOND_PLACE = 'second_place';

/** The new factor each kind adds. A scenario that loses its location loses the fix too. */
const FIX_FACTOR: Record<FixKind, { kind: string; location: string }> = {
  backup_codes: { kind: 'backup_codes', location: SECOND_PLACE },
  trusted_contact: { kind: 'trusted_person', location: 'person' },
  second_email: { kind: 'backup_codes', location: SECOND_PLACE },
  hardware_key: { kind: 'hardware_key', location: 'carried' },
};

export interface ScratchDb {
  /** Bound to an empty database that nothing else uses. */
  query: Query;
  close(): void | Promise<void>;
}

export interface FixRef {
  kind: FixKind;
  /** The account that gets the new path. */
  target: string;
}

export interface Fix extends FixRef {
  targetName: string;
  /** Locked accounts in the scenario without and with the fix. */
  before: number;
  after: number;
  /** Accounts the fix wins back, sorted. */
  regained: string[];
  /** Other candidates that win back exactly the same accounts, in rank order. */
  alternatives: FixRef[];
}

export interface Advice {
  /** Locked accounts in the scenario on the saved graph. */
  before: number;
  /** At most 3, best first. Each one lowers the locked count. */
  fixes: Fix[];
  /** Locked accounts that are lost or in the attacker's hands: no new path brings them back. */
  unfixable: string[];
  /** Candidate fixes re-run in Relate. */
  scored: number;
}

const MAX_FIXES = 3;

const COPY = {
  nodes: `MATCH (n) WHERE n:Account OR n:Factor OR n:RecoveryPath
RETURN elementId(n) AS key, labels(n) AS labels, n.id AS id, n.role AS role, n.location AS location`,
  hasPath: 'MATCH (a:Account)-[:HAS_PATH]->(p:RecoveryPath) RETURN elementId(a) AS from, elementId(p) AS to',
  needs: 'MATCH (p:RecoveryPath)-[:NEEDS]->(n) RETURN elementId(p) AS from, elementId(n) AS to, n.id AS id',
};

const PATH = 'MATCH (a:Account {id: $target}) CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id: $path, scratchFix: true})';
const NEW_FACTOR = '(:Factor {id: $factor, kind: $factorKind, location: $location, scratchFix: true})';
const ADD_FACTOR_PATH = `${PATH}-[:NEEDS]->${NEW_FACTOR}`;
/** The new email account recovers through its own new codes, so it can be lost too. */
const ADD_EMAIL_PATH = `${PATH}-[:NEEDS]->(:Account {id: $email, scratchFix: true})
  -[:HAS_PATH]->(:RecoveryPath {id: $emailPath, scratchFix: true})-[:NEEDS]->${NEW_FACTOR}`;
const REMOVE_FIX = 'MATCH (n) WHERE n.scratchFix = true DETACH DELETE n';

/**
 * Copies the graph into `scratch`: only labels, ids, roles, locations and the two
 * relationship types, which is all runScenario reads. Names and any other
 * property stay behind. Returns every id in use.
 */
async function copyGraph(saved: Query, scratch: Query): Promise<Set<string>> {
  const [{ n } = { n: 0 }] = await scratch('MATCH (n) RETURN count(n) AS n');
  if (n !== 0) throw new Error('advisor: the scratch database is not empty');

  const nodes = new Map<string, { labels: string; row: Record<string, unknown> }>();
  for (const { labels, ...row } of await saved(COPY.nodes)) {
    const own = (labels as string[]).filter((l) => l === 'Account' || l === 'Factor' || l === 'RecoveryPath');
    nodes.set(String(row.key), { labels: own.sort(byId).join(':'), row });
  }
  const hasPath = await saved(COPY.hasPath);
  const needs = await saved(COPY.needs);
  // A need that points at any other node is never met. Keep it, or its path would open.
  for (const { to, id } of needs) {
    if (!nodes.has(String(to))) nodes.set(String(to), { labels: 'Other', row: { key: to, id } });
  }

  for (const labels of new Set([...nodes.values()].map((v) => v.labels))) {
    const rows = [...nodes.values()].filter((v) => v.labels === labels).map((v) => v.row);
    // `labels` is built from the four fixed names above, never from graph data.
    await scratch(
      `UNWIND $rows AS r CREATE (:${labels} {scratchKey: r.key, id: r.id, role: r.role, location: r.location})`,
      { rows },
    );
  }
  for (const [type, rows] of [
    ['HAS_PATH', hasPath],
    ['NEEDS', needs],
  ] as const) {
    await scratch(
      `UNWIND $rows AS r MATCH (x {scratchKey: r.from}), (y {scratchKey: r.to}) CREATE (x)-[:${type}]->(y)`,
      { rows },
    );
  }
  return new Set([...nodes.values()].map((v) => String(v.row.id)));
}

/** An id for a fix node that no node of the graph uses. */
function freshId(base: string, used: Set<string>): string {
  let id = base;
  while (used.has(id)) id += '~';
  return id;
}

const isSubset = (part: string[], whole: Set<string>) => part.every((id) => whole.has(id));

/**
 * The best fixes for a scenario. `saved` is only read. `openScratch` must give a
 * new empty database; it is closed before this returns.
 */
export async function advise(saved: Query, openScratch: () => Promise<ScratchDb>, scenario: Scenario): Promise<Advice> {
  const base = await runScenario(saved, scenario);
  const excluded = new Set(base.excluded);
  const advice: Advice = {
    before: base.locked.length,
    fixes: [],
    unfixable: base.locked.filter((id) => excluded.has(id)),
    scored: 0,
  };
  // A lost or taken account is never recoverable, so a new path on it changes
  // nothing. Neither does one on a recoverable account.
  const targets = base.locked.filter((id) => !excluded.has(id));
  if (targets.length === 0) return advice;

  const candidates: (FixRef & { regained: string[] })[] = [];
  const scratch = await openScratch();
  try {
    const used = await copyGraph(saved, scratch.query);
    const copy = await runScenario(scratch.query, scenario);
    if (JSON.stringify(copy.locked) !== JSON.stringify(base.locked)) {
      throw new Error('advisor: the scratch copy does not match the saved graph');
    }

    const ids = {
      path: freshId('fix:path', used),
      factor: freshId('fix:factor', used),
      email: freshId('fix:email', used),
      emailPath: freshId('fix:email-path', used),
    };
    for (const target of targets) {
      for (const kind of FIX_KINDS) {
        const { kind: factorKind, location } = FIX_FACTOR[kind];
        await scratch.query(kind === 'second_email' ? ADD_EMAIL_PATH : ADD_FACTOR_PATH, {
          ...ids,
          target,
          factorKind,
          location,
        });
        const fixed = await runScenario(scratch.query, scenario);
        await scratch.query(REMOVE_FIX);
        advice.scored++;
        // Counted over the user's own accounts: a fix's new email account is not one.
        const stillLocked = new Set(fixed.locked);
        const regained = base.locked.filter((id) => !stillLocked.has(id));
        if (regained.length > 0) candidates.push({ kind, target, regained });
      }
    }
  } finally {
    await scratch.close();
  }

  const neededBy = new Map(
    (await saved('MATCH (:RecoveryPath)-[:NEEDS]->(a:Account) RETURN a.id AS id, count(*) AS n')).map((r) => [
      String(r.id),
      Number(r.n),
    ]),
  );
  const names = new Map(
    (await saved('MATCH (a:Account) RETURN a.id AS id, a.name AS name')).map((r) => [String(r.id), r.name]),
  );

  // Most accounts won back, then cheapest kind, then the account more paths need, then id.
  candidates.sort(
    (a, b) =>
      b.regained.length - a.regained.length ||
      FIX_KINDS.indexOf(a.kind) - FIX_KINDS.indexOf(b.kind) ||
      (neededBy.get(b.target) ?? 0) - (neededBy.get(a.target) ?? 0) ||
      byId(a.target, b.target),
  );
  // Candidates come largest first, so a later one can equal or sit inside a
  // listed fix, never contain it. Equal: an alternative. Inside: nothing new.
  for (const { kind, target, regained } of candidates) {
    const covering = advice.fixes.filter((f) => isSubset(regained, new Set(f.regained)));
    const same = covering.find((f) => f.regained.length === regained.length);
    if (same) {
      same.alternatives.push({ kind, target });
    } else if (covering.length === 0 && advice.fixes.length < MAX_FIXES) {
      const name = names.get(target);
      advice.fixes.push({
        kind,
        target,
        targetName: typeof name === 'string' && name !== '' ? name : target,
        before: advice.before,
        after: advice.before - regained.length,
        regained,
        alternatives: [],
      });
    }
  }
  return advice;
}
