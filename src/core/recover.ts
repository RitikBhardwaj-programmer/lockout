/**
 * FR2 + FR3: the least fixpoint of recoverability, one Cypher query per round,
 * and the per-path explanation of every account that stays unrecoverable.
 */
import { byId, CYPHER, sortedIds, type ItemRef, type Query } from './model';

export interface FixpointInput {
  /** Factor ids that are held (not lost). */
  factors: string[];
  /** Accounts held from the start (round 0), e.g. an attacker's taken account. */
  seeds?: string[];
  /** Accounts that can never be added (lost or taken over). */
  excluded?: string[];
}

export interface Recovered {
  id: string;
  /** 0 for a seed, else the round in which a path opened. */
  round: number;
  /** The smallest satisfied path id in that round; null for a seed. */
  via: string | null;
}

export interface FixpointResult {
  /** Sorted by round, then id. */
  recovered: Recovered[];
  /** Number of rounds that added at least one account. */
  rounds: number;
}

export async function fixpoint(q: Query, input: FixpointInput): Promise<FixpointResult> {
  const excluded = sortedIds(input.excluded ?? []);
  const recovered: Recovered[] = sortedIds(input.seeds ?? []).map((id) => ({ id, round: 0, via: null }));
  const held = new Set(recovered.map((r) => r.id));
  const factors = sortedIds(input.factors);

  // Each productive round adds at least one account, so the loop ends after at
  // most (number of accounts) rounds; the guard only stops a broken engine.
  for (let round = 1; round <= 100_000; round++) {
    const rows = await q(CYPHER.round, { factors, accounts: [...held], excluded });
    const added = rows
      .map((row) => ({ id: String(row.id), round, via: String(row.via) }))
      .filter((r) => !held.has(r.id))
      .sort((a, b) => byId(a.id, b.id));
    if (added.length === 0) return { recovered, rounds: round - 1 };
    for (const r of added) {
      held.add(r.id);
      recovered.push(r);
    }
  }
  throw new Error('fixpoint did not converge');
}

export type ExplanationStatus = 'no_paths' | 'blocked' | 'lost' | 'taken_over';

export interface PathExplanation {
  id: string;
  /** Number of needs on the path; 0 means the path is empty and never opens. */
  needs: number;
  empty: boolean;
  /** Needs that are not met, sorted by type then id. */
  missing: ItemRef[];
}

export interface Explanation {
  account: string;
  status: ExplanationStatus;
  /** Sorted by path id. */
  paths: PathExplanation[];
}

export interface ExplainInput {
  factors: string[];
  recovered: string[];
  /** Accounts lost by the user (manual toggle). */
  excluded: string[];
  takenOver: string[];
}

/** One entry per unrecoverable account, sorted by account id. */
export async function explain(q: Query, input: ExplainInput): Promise<Explanation[]> {
  const rows = await q(CYPHER.explain, { factors: sortedIds(input.factors), accounts: sortedIds(input.recovered) });
  const excluded = new Set(input.excluded);
  const takenOver = new Set(input.takenOver);
  const accounts = new Map<string, Map<string, PathExplanation>>();

  for (const row of rows) {
    const account = String(row.account);
    const paths = accounts.get(account) ?? new Map<string, PathExplanation>();
    accounts.set(account, paths);
    if (row.path === null || row.path === undefined) continue;
    const id = String(row.path);
    const path = paths.get(id) ?? { id, needs: 0, empty: true, missing: [] };
    paths.set(id, path);
    // `type` is null only when there is no need; a need may lack an id.
    if (row.type === null || row.type === undefined) continue;
    path.needs++;
    path.empty = false;
    if (row.met !== true) path.missing.push({ type: row.type as ItemRef['type'], id: String(row.need) });
  }

  return [...accounts.entries()]
    .sort(([a], [b]) => byId(a, b))
    .map(([account, paths]) => ({
      account,
      status: takenOver.has(account)
        ? 'taken_over'
        : excluded.has(account)
          ? 'lost'
          : paths.size === 0
            ? 'no_paths'
            : 'blocked',
      paths: [...paths.values()]
        .sort((a, b) => byId(a.id, b.id))
        .map((p) => ({ ...p, missing: p.missing.sort((a, b) => byId(`${a.type}:${a.id}`, `${b.type}:${b.id}`)) })),
    }));
}
