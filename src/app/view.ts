/**
 * What a scenario result means for each node, path and edge. Pure: the graph
 * view and the panels read it. It decides nothing about recoverability; that is
 * the core's result.
 */
import type { ScenarioResult } from '../core/scenarios';
import type { Graph, PathNode } from './graph';

export type AccountState =
  | 'ok'
  | 'locked'
  | 'cycle' // locked, and in a lockout cycle
  | 'lost' // marked lost by the user
  | 'taken' // an attacker controls it
  | 'reach'; // an attacker can recover it

export type PathState =
  | 'via' // the path the recovery order uses
  | 'open' // all needs met, another path is used
  | 'blocked' // a need is missing
  | 'cycle' // blocked only by accounts, in a lockout cycle
  | 'attacker' // the attacker can satisfy it
  | 'excluded' // all needs met, but its account is lost or in the attacker's hands
  | 'empty'; // no needs set; it never opens

export type EdgeState = 'ok' | 'missing' | 'cycle' | 'attacker';

export interface ScenarioView {
  accounts: Map<string, AccountState>;
  lostFactors: Set<string>;
  paths: Map<string, PathState>;
  /** Keyed by needKey(): the edge from a need to its path. */
  needs: Map<string, EdgeState>;
}

export const pathKey = (path: Pick<PathNode, 'account' | 'id'>): string => JSON.stringify([path.account, path.id]);
export const needKey = (path: Pick<PathNode, 'account' | 'id'>, type: string, id: string): string =>
  JSON.stringify([path.account, path.id, type, id]);

export function scenarioView(graph: Graph, result: ScenarioResult): ScenarioView {
  const locked = new Set(result.locked);
  const lost = new Set(result.lostAccounts);
  const taken = new Set(result.takenOver);
  const reach = new Set(result.takeoverReach);
  const lostFactors = new Set(result.lostFactors);
  const cycleOf = new Map(result.cycles.flatMap((members, index) => members.map((id) => [id, index] as const)));
  const via = new Map(result.recovered.map((r) => [r.id, r.via]));

  const accounts = new Map<string, AccountState>();
  for (const { id } of graph.accounts) {
    accounts.set(
      id,
      // Same order as explain() in core/recover.ts: the attacker before "lost".
      taken.has(id)
        ? 'taken'
        : reach.has(id)
          ? 'reach'
          : lost.has(id)
            ? 'lost'
            : cycleOf.has(id)
              ? 'cycle'
              : locked.has(id)
                ? 'locked'
                : 'ok',
    );
  }

  const attackerHolds = (id: string) => taken.has(id) || reach.has(id);
  const paths = new Map<string, PathState>();
  const needs = new Map<string, EdgeState>();

  for (const path of graph.paths) {
    const met = (need: PathNode['needs'][number]) =>
      need.type === 'Factor' ? !lostFactors.has(need.id) : need.type === 'Account' && !locked.has(need.id);
    const missing = path.needs.filter((n) => !met(n));
    const byAttacker =
      attackerHolds(path.account) &&
      !taken.has(path.account) &&
      path.needs.length > 0 &&
      path.needs.every((n) => n.type === 'Account' && attackerHolds(n.id));
    const cycle = cycleOf.get(path.account);
    // An edge of the lockout-cycle graph (docs/semantics.md): the path waits only
    // for blocked accounts. It is drawn when a member of the same cycle is one.
    const inCycle =
      cycle !== undefined &&
      missing.length > 0 &&
      missing.every((n) => n.type === 'Account' && (accounts.get(n.id) === 'locked' || accounts.get(n.id) === 'cycle')) &&
      missing.some((n) => cycleOf.get(n.id) === cycle);

    const state: PathState =
      path.needs.length === 0
        ? 'empty'
        : byAttacker
          ? 'attacker'
          : inCycle
            ? 'cycle'
            : missing.length > 0
              ? 'blocked'
              : locked.has(path.account)
                ? 'excluded'
                : via.get(path.account) === path.id
                  ? 'via'
                  : 'open';
    paths.set(pathKey(path), state);

    for (const need of path.needs) {
      const edge: EdgeState =
        state === 'attacker'
          ? 'attacker'
          : state === 'cycle' && need.type === 'Account' && cycleOf.get(need.id) === cycle
            ? 'cycle'
            : met(need)
              ? 'ok'
              : 'missing';
      needs.set(needKey(path, need.type, need.id), edge);
    }
  }

  return { accounts, lostFactors, paths, needs };
}
