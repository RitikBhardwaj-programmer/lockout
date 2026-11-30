/**
 * Graph schema and the Cypher the core runs. Rules: docs/semantics.md.
 * (:Account)-[:HAS_PATH]->(:RecoveryPath)-[:NEEDS]->(:Factor|:Account)
 */
import type { Params } from '../engine/protocol';

export type Row = Record<string, unknown>;

/** Runs one Cypher statement and returns its rows; rejects on an engine error. */
export type Query = (cypher: string, params?: Params) => Promise<Row[]>;

export type NodeType = 'Account' | 'Factor';

export interface ItemRef {
  type: NodeType | 'Other';
  id: string;
}

export const FACTOR_KINDS = [
  'device',
  'phone_number',
  'authenticator',
  'passkey',
  'hardware_key',
  'backup_codes',
  'trusted_person',
  'password',
] as const;
export type FactorKind = (typeof FACTOR_KINDS)[number];

/**
 * A need is met when it is a held factor or an account already in $accounts.
 * Matched by label AND id, so a factor and an account may share an id.
 * coalesce: a need without an id gives null, and `NOT null` would let it pass
 * the "nothing missing" count. Unknown is treated as not met.
 */
const NEED_MET = 'coalesce(((n:Factor AND n.id IN $factors) OR (n:Account AND n.id IN $accounts)), false)';

export const CYPHER = {
  /**
   * One fixpoint round: accounts not yet held and not excluded that have a
   * non-empty path whose needs are all met. `via` = smallest such path id.
   */
  round: `MATCH (a:Account)-[:HAS_PATH]->(p:RecoveryPath)
WHERE NOT a.id IN $accounts AND NOT a.id IN $excluded
  AND COUNT { (p)-[:NEEDS]->() } > 0
  AND COUNT { MATCH (p)-[:NEEDS]->(n) WHERE NOT ${NEED_MET} } = 0
RETURN a.id AS id, min(p.id) AS via`,

  /** Every path and need of the accounts not in $accounts, with a met flag. */
  explain: `MATCH (a:Account) WHERE NOT a.id IN $accounts
OPTIONAL MATCH (a)-[:HAS_PATH]->(p:RecoveryPath)
OPTIONAL MATCH (p)-[:NEEDS]->(n)
RETURN a.id AS account, p.id AS path, n.id AS need,
  CASE WHEN n IS NULL THEN null WHEN n:Factor THEN 'Factor' WHEN n:Account THEN 'Account' ELSE 'Other' END AS type,
  CASE WHEN n IS NULL THEN null ELSE ${NEED_MET} END AS met`,

  accountIds: 'MATCH (a:Account) RETURN a.id AS id',
  factors: 'MATCH (f:Factor) RETURN f.id AS id, f.location AS location, f.role AS role',
  accountsByRole: 'MATCH (a:Account) WHERE a.role = $role RETURN a.id AS id',

  /** Items that some path needs: only these can have a non-zero SPOF impact. */
  neededItems: `MATCH (:RecoveryPath)-[:NEEDS]->(n)
RETURN DISTINCT n.id AS id, CASE WHEN n:Factor THEN 'Factor' WHEN n:Account THEN 'Account' ELSE 'Other' END AS type`,
} as const;

/** Code-unit order, the same everywhere (Cypher collation is not relied on). */
export function byId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortedIds(ids: Iterable<string>): string[] {
  return [...new Set(ids)].sort(byId);
}
