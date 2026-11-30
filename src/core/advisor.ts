/**
 * FR7: the deterministic advisor. A candidate fix adds ONE new recovery path to
 * one locked account, or closes an attacker-usable path when a takeover reaches
 * further accounts (`remove_path`, `harden_path`). Each candidate is scored by
 * re-running runScenario in Relate on a graph that holds the fix. Rules: docs/semantics.md.
 *
 * THE SAVED GRAPH IS NEVER WRITTEN TO. The advisor only reads it. It copies the
 * parts that decide recoverability into a SCRATCH database (a second, in-memory
 * RelateDb), and adds and removes the fix nodes only there. It refuses a scratch
 * database that is not empty, so the saved graph cannot be passed in by mistake.
 */
import { byId, sortedIds, type Query } from './model';
import { runScenario, type Scenario, type ScenarioResult } from './scenarios';

/** Cheapest first: when two fixes score the same, the earlier kind is listed. */
export const FIX_KINDS = [
  'remove_path',
  'backup_codes',
  'trusted_contact',
  'second_email',
  'hardware_key',
  'harden_path',
] as const;
export type FixKind = (typeof FIX_KINDS)[number];

const ADD_KINDS = ['backup_codes', 'trusted_contact', 'second_email', 'hardware_key'] as const;

export const FIX_LABELS: Record<FixKind, string> = {
  remove_path: 'Remove a recovery option the attacker can use',
  backup_codes: 'Print backup codes and keep them in a second place',
  trusted_contact: 'Add a trusted contact',
  second_email: 'Add a second email as a recovery path, with its own backup codes in a second place',
  hardware_key: 'Register a spare hardware key and carry it',
  harden_path: 'Require a security key on a recovery option the attacker can use',
};

export const SECOND_PLACE = 'second_place';

/** The new factor each factor-adding kind creates. A scenario that loses its location loses the fix too. */
export const FIX_FACTOR: Record<Exclude<FixKind, 'remove_path'>, { kind: string; location: string }> = {
  backup_codes: { kind: 'backup_codes', location: SECOND_PLACE },
  trusted_contact: { kind: 'trusted_person', location: 'person' },
  second_email: { kind: 'backup_codes', location: SECOND_PLACE },
  hardware_key: { kind: 'hardware_key', location: 'carried' },
  harden_path: { kind: 'hardware_key', location: 'carried' },
};

export interface ScratchDb {
  /** Bound to an empty database that nothing else uses. */
  query: Query;
  close(): void | Promise<void>;
}

export interface FixRef {
  kind: FixKind;
  /** The account that gets the new path, or owns the path changed by the fix. */
  target: string;
  /** RecoveryPath id, set for `remove_path` and `harden_path` only. */
  path?: string;
  /** Sorted account ids the path needs, set for `remove_path` and `harden_path` only. */
  via?: string[];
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
  /** Locked accounts that are lost or in the attacker's hands and no single fix brings back. */
  unfixable: string[];
  /** Candidate fixes re-run in Relate. */
  scored: number;
}

/** Detail line for a fix card or alternative entry. */
export function fixDetail(fix: FixRef, accountName: (id: string) => string): string {
  const target = accountName(fix.target);
  if (fix.kind === 'remove_path') {
    const via = (fix.via ?? []).map(accountName).join(' and ');
    return `At ${target}: stop allowing recovery through ${via}.`;
  }
  if (fix.kind === 'harden_path') {
    const via = (fix.via ?? []).map(accountName).join(' and ');
    return `At ${target}: turn on 2-step verification with a security key, so recovery through ${via} alone is not enough.`;
  }
  return `Add it to ${target}.`;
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
const ATTACKER_PATHS = `MATCH (a:Account)-[:HAS_PATH]->(p:RecoveryPath)-[:NEEDS]->(n:Account)
WHERE a.id IN $reach
  AND COUNT { (p)-[:NEEDS]->() } > 0
  AND COUNT { MATCH (p)-[:NEEDS]->(m) WHERE NOT coalesce((m:Account AND m.id IN $attacker), false) } = 0
RETURN a.id AS target, a.scratchKey AS accountKey, p.id AS path, p.scratchKey AS pathKey, collect(DISTINCT n.id) AS via`;
const REMOVE_HAS_PATH =
  'MATCH (a:Account {scratchKey: $accountKey})-[r:HAS_PATH]->(p:RecoveryPath {scratchKey: $pathKey}) DELETE r';
const RESTORE_HAS_PATH =
  'MATCH (a:Account {scratchKey: $accountKey}), (p:RecoveryPath {scratchKey: $pathKey}) CREATE (a)-[:HAS_PATH]->(p)';
const HARDEN_PATH = `MATCH (p:RecoveryPath {scratchKey: $pathKey})
CREATE (p)-[:NEEDS]->${NEW_FACTOR}`;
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

type Candidate = FixRef & { regained: string[] };

const isSubset = (part: string[], whole: Set<string>) => part.every((id) => whole.has(id));

const toRef = ({ kind, target, path, via }: FixRef): FixRef =>
  path !== undefined ? { kind, target, path, via } : { kind, target };

function regainedFrom(baseLocked: string[], fixedLocked: string[]): string[] {
  const stillLocked = new Set(fixedLocked);
  return baseLocked.filter((id) => !stillLocked.has(id));
}

/** Scores `remove_path` and `harden_path` on every attacker-openable path of `base.takeoverReach`. */
async function scoreTakeoverPaths(
  saved: Query,
  scratch: Query,
  scenario: Scenario,
  base: ScenarioResult,
  factorId: string,
  candidates: Candidate[],
): Promise<number> {
  const noLossLocked = new Set((await runScenario(saved, {})).locked);
  const attacker = [...base.takenOver, ...base.takeoverReach];
  const paths = await scratch(ATTACKER_PATHS, { reach: base.takeoverReach, attacker });
  let scored = 0;

  for (const row of paths) {
    const target = String(row.target);
    const path = String(row.path);
    const via = sortedIds((row.via as unknown[]).map(String));
    const keys = { accountKey: row.accountKey, pathKey: row.pathKey };

    await scratch(REMOVE_HAS_PATH, keys);
    const removed = regainedFrom(base.locked, (await runScenario(scratch, scenario)).locked);
    // Guard: reject removal if it locks any account under no loss that was not already locked.
    const safe =
      removed.length > 0 && (await runScenario(scratch, {})).locked.every((id) => noLossLocked.has(id));
    await scratch(RESTORE_HAS_PATH, keys);
    scored++;
    if (safe) candidates.push({ kind: 'remove_path', target, path, via, regained: removed });

    await scratch(HARDEN_PATH, {
      pathKey: row.pathKey,
      factor: factorId,
      factorKind: FIX_FACTOR.harden_path.kind,
      location: FIX_FACTOR.harden_path.location,
    });
    const hardened = regainedFrom(base.locked, (await runScenario(scratch, scenario)).locked);
    await scratch(REMOVE_FIX);
    scored++;
    if (hardened.length > 0) candidates.push({ kind: 'harden_path', target, path, via, regained: hardened });
  }
  return scored;
}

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
  if (targets.length === 0 && base.takeoverReach.length === 0) return advice;

  const candidates: Candidate[] = [];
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
      for (const kind of ADD_KINDS) {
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
        const regained = regainedFrom(base.locked, fixed.locked);
        if (regained.length > 0) candidates.push({ kind, target, regained });
      }
    }
    if (base.takeoverReach.length > 0) {
      advice.scored += await scoreTakeoverPaths(saved, scratch.query, scenario, base, ids.factor, candidates);
    }
  } finally {
    await scratch.close();
  }

  const regainable = new Set(candidates.flatMap((c) => c.regained));
  advice.unfixable = base.locked.filter((id) => excluded.has(id) && !regainable.has(id));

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
      byId(a.target, b.target) ||
      byId(a.path ?? '', b.path ?? ''),
  );
  // Candidates come largest first, so a later one can equal or sit inside a
  // listed fix, never contain it. Equal: an alternative. Inside: nothing new.
  for (const candidate of candidates) {
    const { target, regained } = candidate;
    const covering = advice.fixes.filter((f) => isSubset(regained, new Set(f.regained)));
    const same = covering.find((f) => f.regained.length === regained.length);
    if (same) {
      same.alternatives.push(toRef(candidate));
    } else if (covering.length === 0 && advice.fixes.length < MAX_FIXES) {
      const name = names.get(target);
      advice.fixes.push({
        ...toRef(candidate),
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
