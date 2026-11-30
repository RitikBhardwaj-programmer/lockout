/** The saved graph as plain objects, for drawing, listing and editing. Reads only. */
import { byId, type ItemRef, type Query } from '../core/model';

export interface AccountNode {
  id: string;
  name: string;
  role?: string;
}

export interface FactorNode {
  id: string;
  name: string;
  kind?: string;
  location?: string;
  role?: string;
}

export interface PathNode {
  id: string;
  account: string;
  /** Factors first, then accounts, each by id. */
  needs: ItemRef[];
}

export interface Graph {
  accounts: AccountNode[];
  factors: FactorNode[];
  paths: PathNode[];
}

export const EMPTY_GRAPH: Graph = { accounts: [], factors: [], paths: [] };

export const GRAPH_QUERIES = {
  accounts: 'MATCH (a:Account) RETURN a.id AS id, a.name AS name, a.role AS role',
  factors:
    'MATCH (f:Factor) RETURN f.id AS id, f.name AS name, f.kind AS kind, f.location AS location, f.role AS role',
  paths: `MATCH (a:Account)-[:HAS_PATH]->(p:RecoveryPath)
OPTIONAL MATCH (p)-[:NEEDS]->(n)
RETURN a.id AS account, p.id AS id, n.id AS need,
  CASE WHEN n IS NULL THEN null WHEN n:Factor THEN 'Factor' WHEN n:Account THEN 'Account' ELSE 'Other' END AS type`,
} as const;

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** Only the properties that exist, so an absent one stays absent. */
function optional<K extends string>(row: Record<string, unknown>, keys: K[]): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = text(row[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export async function loadGraph(q: Query): Promise<Graph> {
  const accounts = (await q(GRAPH_QUERIES.accounts))
    .map((r) => ({ id: String(r.id), name: text(r.name) ?? String(r.id), ...optional(r, ['role']) }))
    .sort((a, b) => byId(a.id, b.id));
  const factors = (await q(GRAPH_QUERIES.factors))
    .map((r) => ({ id: String(r.id), name: text(r.name) ?? String(r.id), ...optional(r, ['kind', 'location', 'role']) }))
    .sort((a, b) => byId(a.id, b.id));

  const paths = new Map<string, PathNode>();
  for (const row of await q(GRAPH_QUERIES.paths)) {
    const account = String(row.account);
    const id = String(row.id);
    const key = JSON.stringify([account, id]);
    const path = paths.get(key) ?? { id, account, needs: [] };
    paths.set(key, path);
    if (row.need !== null && row.need !== undefined) {
      path.needs.push({ type: row.type as ItemRef['type'], id: String(row.need) });
    }
  }
  const order = (a: ItemRef, b: ItemRef) =>
    (a.type === b.type ? 0 : a.type === 'Factor' ? -1 : 1) || byId(a.id, b.id);

  return {
    accounts,
    factors,
    paths: [...paths.values()]
      .map((p) => ({ ...p, needs: p.needs.sort(order) }))
      .sort((a, b) => byId(a.account, b.account) || byId(a.id, b.id)),
  };
}
