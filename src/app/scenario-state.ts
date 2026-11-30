/**
 * What the user has chosen in the scenario bar: one of the presets, or their own
 * set of losses. The first manual toggle turns a preset into the explicit list
 * of what it lost, so any item can be taken out again.
 */
import { PRESETS, type Preset, type Scenario, type ScenarioResult } from '../core/scenarios';
import type { Graph } from './graph';

export type ScenarioState =
  | { preset: string }
  | { preset: null; factors: string[]; accounts: string[]; takeover: string[]; from?: string };

export const NO_LOSS: ScenarioState = { preset: null, factors: [], accounts: [], takeover: [] };

export const presetById = (id: string): Preset | undefined => PRESETS.find((p) => p.id === id);

/** Ids that no longer exist (after an edit) are left out; runScenario rejects unknown ids. */
export function toScenario(state: ScenarioState, graph: Graph): Scenario {
  if (state.preset !== null) return presetById(state.preset)!.scenario;
  const factors = new Set(graph.factors.map((f) => f.id));
  const accounts = new Set(graph.accounts.map((a) => a.id));
  return {
    factors: state.factors.filter((id) => factors.has(id)),
    accounts: state.accounts.filter((id) => accounts.has(id)),
    takeover: state.takeover.filter((id) => accounts.has(id)),
  };
}

/** False when the graph lacks what the preset needs (an account with its role). */
export function presetAvailable(preset: Preset, graph: Graph): boolean {
  const role = preset.scenario.takeoverRole;
  return graph.accounts.length > 0 && (role === undefined || graph.accounts.some((a) => a.role === role));
}

export type ToggleKind = 'factor' | 'account' | 'takeover';

/** Flips one item. `result` must be the result of `state`. */
export function toggle(state: ScenarioState, result: ScenarioResult, kind: ToggleKind, id: string): ScenarioState {
  const base =
    state.preset === null
      ? state
      : {
          preset: null,
          factors: result.lostFactors,
          accounts: result.lostAccounts,
          takeover: result.takenOver,
          from: presetById(state.preset)!.label,
        };
  const key = kind === 'factor' ? 'factors' : kind === 'account' ? 'accounts' : 'takeover';
  const list = base[key];
  const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id].sort();
  const changed = { ...base, [key]: next };
  // Nothing lost at all is "No loss" again.
  return changed.factors.length + changed.accounts.length + changed.takeover.length === 0 ? NO_LOSS : changed;
}

export function scenarioTitle(state: ScenarioState): string {
  if (state.preset !== null) return presetById(state.preset)!.label;
  if (state.factors.length + state.accounts.length + state.takeover.length === 0) return 'No loss';
  return state.from === undefined ? 'Your own scenario' : `${state.from}, changed by you`;
}
