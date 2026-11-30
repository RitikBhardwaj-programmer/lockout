/**
 * FR5: scenarios. A scenario loses factors (by id, location or device role),
 * marks accounts lost, or hands accounts to an attacker. Rules: docs/semantics.md.
 */
import { findCycles } from './cycles';
import { CYPHER, sortedIds, type Query } from './model';
import { explain, fixpoint, type Explanation, type Recovered } from './recover';

export interface Scenario {
  /** Factor ids lost. */
  factors?: string[];
  /** Every factor at one of these locations is lost (out of reach). */
  locations?: string[];
  /** Every factor with one of these roles is lost (e.g. the phone itself). */
  roles?: string[];
  /** Account ids the user has lost (manual toggle). */
  accounts?: string[];
  /** Account ids an attacker controls. */
  takeover?: string[];
  /** Accounts with this role are taken over (e.g. primary_email). */
  takeoverRole?: string;
}

export interface Preset {
  id: string;
  label: string;
  scenario: Scenario;
}

export const PRESETS: Preset[] = [
  {
    id: 'phone_stolen_abroad',
    label: 'Phone stolen abroad',
    scenario: { roles: ['phone'], locations: ['phone', 'home'] },
  },
  {
    id: 'devices_lost_home',
    label: 'Laptop and phone lost (fire or theft at home)',
    scenario: { roles: ['phone', 'laptop'], locations: ['phone', 'laptop', 'home'] },
  },
  {
    id: 'email_takeover',
    label: 'Primary email taken over',
    scenario: { takeoverRole: 'primary_email' },
  },
];

export interface ScenarioResult {
  lostFactors: string[];
  heldFactors: string[];
  lostAccounts: string[];
  takenOver: string[];
  /** Accounts an attacker reaches from the taken accounts alone (not the taken ones). */
  takeoverReach: string[];
  /** Accounts that can never be added: lost, taken over, or in the reach. */
  excluded: string[];
  recovered: Recovered[];
  rounds: number;
  /** Every unrecoverable account, sorted. */
  locked: string[];
  explanations: Explanation[];
  cycles: string[][];
}

export async function runScenario(q: Query, scenario: Scenario): Promise<ScenarioResult> {
  const factorRows = await q(CYPHER.factors);
  const accountIds = new Set((await q(CYPHER.accountIds)).map((r) => String(r.id)));
  const factorIds = new Set(factorRows.map((r) => String(r.id)));

  // Unknown ids are an error, never silently ignored (a typo would show false safety).
  const unknown = [
    ...(scenario.factors ?? []).filter((id) => !factorIds.has(id)),
    ...[...(scenario.accounts ?? []), ...(scenario.takeover ?? [])].filter((id) => !accountIds.has(id)),
  ];
  if (unknown.length > 0) throw new Error(`Unknown ids in scenario: ${sortedIds(unknown).join(', ')}`);

  const lostById = new Set(scenario.factors ?? []);
  const locations = new Set(scenario.locations ?? []);
  const roles = new Set(scenario.roles ?? []);
  const has = (set: Set<string>, value: unknown) => typeof value === 'string' && set.has(value);
  const lostFactors = sortedIds(
    factorRows
      .filter((r) => has(lostById, r.id) || has(locations, r.location) || has(roles, r.role))
      .map((r) => String(r.id)),
  );
  const lost = new Set(lostFactors);
  const heldFactors = sortedIds([...factorIds].filter((id) => !lost.has(id)));

  const takenOver = new Set(scenario.takeover ?? []);
  if (scenario.takeoverRole !== undefined) {
    const byRole = (await q(CYPHER.accountsByRole, { role: scenario.takeoverRole })).map((r) => String(r.id));
    if (byRole.length === 0) throw new Error(`No account has the role ${scenario.takeoverRole}`);
    for (const id of byRole) takenOver.add(id);
  }

  // The attacker holds only the taken accounts: no factors of the user.
  let takeoverReach: string[] = [];
  if (takenOver.size > 0) {
    const attacker = await fixpoint(q, { factors: [], seeds: [...takenOver] });
    takeoverReach = sortedIds(attacker.recovered.filter((r) => r.round > 0).map((r) => r.id));
  }

  const lostAccounts = sortedIds(scenario.accounts ?? []);
  const excluded = sortedIds([...lostAccounts, ...takenOver, ...takeoverReach]);
  const { recovered, rounds } = await fixpoint(q, { factors: heldFactors, excluded });
  const recoveredIds = new Set(recovered.map((r) => r.id));
  const locked = sortedIds([...accountIds].filter((id) => !recoveredIds.has(id)));

  const explanations = await explain(q, {
    factors: heldFactors,
    recovered: [...recoveredIds],
    excluded: lostAccounts,
    takenOver: [...takenOver, ...takeoverReach],
  });

  return {
    lostFactors,
    heldFactors,
    lostAccounts,
    takenOver: sortedIds(takenOver),
    takeoverReach,
    excluded,
    recovered,
    rounds,
    locked,
    explanations,
    cycles: findCycles(explanations),
  };
}
