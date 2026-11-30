/** Ids to the names the user gave them. */
import type { AccountNode, FactorNode, Graph } from '../app/graph';
import type { ItemRef } from '../core/model';

export interface Names {
  graph: Graph;
  accounts: Map<string, AccountNode>;
  factors: Map<string, FactorNode>;
  account(id: string): string;
  item(ref: Pick<ItemRef, 'type' | 'id'>): string;
}

export function names(graph: Graph): Names {
  const accounts = new Map(graph.accounts.map((a) => [a.id, a]));
  const factors = new Map(graph.factors.map((f) => [f.id, f]));
  const account = (id: string) => accounts.get(id)?.name ?? id;
  return {
    graph,
    accounts,
    factors,
    account,
    item: ({ type, id }) => (type === 'Account' ? account(id) : type === 'Factor' ? (factors.get(id)?.name ?? id) : id),
  };
}

/** What the panels can ask the app to do. */
export interface PanelActions {
  select(item: ItemRef | null): void;
  showGroup(accounts: string[]): void;
  toggle(kind: 'factor' | 'account' | 'takeover', id: string): void;
  edit(item: ItemRef): void;
}
