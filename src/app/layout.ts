/**
 * Fixed left-to-right positions: factors in the first column, then the accounts
 * in the round in which they come back when nothing is lost. A scenario never
 * moves a node, so a lockout reads as colour spreading over a map you know.
 */
import { byId } from '../core/model';
import type { Graph } from './graph';
import { pathKey } from './view';

export interface Point {
  x: number;
  y: number;
}

export interface Layout {
  factors: Map<string, Point>;
  accounts: Map<string, Point>;
  /** Keyed by pathKey(). */
  paths: Map<string, Point>;
}

export const ROW = 54;
export const COLUMN = 330;
/** A longer column is split, so a large graph does not become a thin strip. */
export const MAX_ROWS = 18;
const PATH_OFFSET = 152;
const SWEEPS = 4;

/** Moves each partner that is in the same column to just after the first of the pair. */
function keepTogether(ids: string[], partners: Map<string, string[]>): void {
  const inColumn = new Set(ids);
  const placed = new Set<string>();
  const order: string[] = [];
  const place = (id: string) => {
    if (placed.has(id)) return;
    placed.add(id);
    order.push(id);
    for (const partner of partners.get(id) ?? []) if (inColumn.has(partner)) place(partner);
  };
  ids.forEach(place);
  ids.splice(0, ids.length, ...order);
}

/** `rounds`: account id -> recovery round with no loss. A missing account never comes back. */
export function layoutGraph(graph: Graph, rounds: Map<string, number>): Layout {
  const last = Math.max(0, ...rounds.values()) + 1;
  const byRound = new Map<number, string[]>();
  for (const { id } of graph.accounts) {
    const round = rounds.get(id) ?? last;
    byRound.set(round, [...(byRound.get(round) ?? []), id]);
  }
  const columns: string[][] = [...byRound.keys()].sort((a, b) => a - b).map((r) => byRound.get(r)!.sort(byId));

  // Neighbours: which factors and accounts feed an account, and which accounts it feeds.
  const links = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    links.set(a, (links.get(a) ?? new Set()).add(b));
    links.set(b, (links.get(b) ?? new Set()).add(a));
  };
  const needsAccount = new Map<string, Set<string>>();
  for (const path of graph.paths) {
    for (const need of path.needs) {
      link(`${need.type}:${need.id}`, `Account:${path.account}`);
      if (need.type === 'Account') {
        needsAccount.set(path.account, (needsAccount.get(path.account) ?? new Set()).add(need.id));
      }
    }
  }
  // Two accounts that need each other are drawn as neighbours, so their cycle is easy to see.
  const mutual = new Map<string, string[]>();
  for (const [account, others] of needsAccount) {
    mutual.set(account, [...others].filter((other) => needsAccount.get(other)?.has(account)).sort(byId));
  }

  const factorColumn = graph.factors.map((f) => f.id).sort(byId);
  const y = new Map<string, number>();
  const tallest = Math.min(MAX_ROWS, Math.max(1, ...columns.map((c) => c.length)));
  const height = (tallest - 1) * ROW;
  const factorGap = factorColumn.length > 1 ? Math.max(ROW, height / (factorColumn.length - 1)) : ROW;
  const spread = (keys: string[], gap: number) => {
    keys.forEach((key, i) => y.set(key, (i - (keys.length - 1) / 2) * gap));
  };

  /** Orders a column by the mean height of each node's neighbours (fewer crossings). */
  const reorder = (type: 'Factor' | 'Account', ids: string[], gap: number) => {
    const weight = (id: string) => {
      const near = [...(links.get(`${type}:${id}`) ?? [])].map((k) => y.get(k)).filter((v) => v !== undefined);
      return near.length > 0 ? near.reduce((sum, v) => sum + v, 0) / near.length : (y.get(`${type}:${id}`) ?? 0);
    };
    const weights = new Map(ids.map((id) => [id, weight(id)]));
    ids.sort((a, b) => weights.get(a)! - weights.get(b)! || byId(a, b));
    if (type === 'Account') keepTogether(ids, mutual);
    spread(
      ids.map((id) => `${type}:${id}`),
      gap,
    );
  };

  spread(
    factorColumn.map((id) => `Factor:${id}`),
    factorGap,
  );
  for (const column of columns) {
    spread(
      column.map((id) => `Account:${id}`),
      ROW,
    );
  }
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    for (const column of columns) reorder('Account', column, ROW);
    reorder('Factor', factorColumn, factorGap);
  }

  const layout: Layout = { factors: new Map(), accounts: new Map(), paths: new Map() };
  for (const id of factorColumn) layout.factors.set(id, { x: 0, y: y.get(`Factor:${id}`)! });

  let x = COLUMN;
  for (const column of columns) {
    for (let start = 0; start < column.length; start += MAX_ROWS) {
      const part = column.slice(start, start + MAX_ROWS);
      part.forEach((id, i) => layout.accounts.set(id, { x, y: (i - (part.length - 1) / 2) * ROW }));
      x += COLUMN;
    }
  }

  const perAccount = new Map<string, string[]>();
  for (const path of graph.paths) {
    perAccount.set(path.account, [...(perAccount.get(path.account) ?? []), pathKey(path)]);
  }
  for (const [account, keys] of perAccount) {
    const at = layout.accounts.get(account);
    if (!at) continue;
    const gap = Math.min(14, (ROW - 8) / keys.length);
    keys.forEach((key, i) =>
      layout.paths.set(key, { x: at.x - PATH_OFFSET, y: at.y + (i - (keys.length - 1) / 2) * gap }),
    );
  }
  return layout;
}
