/**
 * FR8: the break-glass sheet, the order in which to get accounts back. The order
 * is the fixpoint's rounds, and each step uses the path in `via`.
 *
 * It holds names, methods and locations only. The queries below name every
 * property they read (id, name, kind, location), so no password, code value or
 * other property of a node can reach the sheet. Never return a whole node here.
 */
import { byId, type Query } from './model';
import type { ExplanationStatus } from './recover';
import type { ScenarioResult } from './scenarios';

export interface SheetMethod {
  type: 'factor' | 'account';
  name: string;
  /** Factor only: the factor kind, e.g. backup_codes. */
  kind?: string;
  /** Factor only: where it is. */
  location?: string;
  /** Account only: the earlier step that gets this account back. */
  step?: number;
}

export interface SheetStep {
  /** 1, 2, 3, ... in the order to follow. */
  step: number;
  /** The fixpoint round; never lower than the step before. */
  round: number;
  account: string;
  /** Everything this step needs, factors first. */
  methods: SheetMethod[];
  /** The step as one printable line. */
  line: string;
}

export interface BreakGlassSheet {
  steps: SheetStep[];
  /** Accounts the sheet cannot get back, by name. */
  notRecoverable: { account: string; reason: ExplanationStatus }[];
}

type Base = Pick<ScenarioResult, 'heldFactors' | 'recovered' | 'explanations'>;

const NAMES = 'MATCH (a:Account) RETURN a.id AS id, a.name AS name';

const VIA_NEEDS = `UNWIND $steps AS s
MATCH (a:Account {id: s.account})-[:HAS_PATH]->(p:RecoveryPath {id: s.via})-[:NEEDS]->(n)
RETURN s.account AS account, elementId(p) AS path, n.id AS id, n.name AS name, n.kind AS kind, n.location AS location,
  CASE WHEN n:Factor THEN 'Factor' WHEN n:Account THEN 'Account' ELSE 'Other' END AS type`;

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** `base` must come from runScenario on the same graph; a stale one is an error. */
export async function breakGlass(q: Query, base: Base): Promise<BreakGlassSheet> {
  const names = new Map((await q(NAMES)).map((r) => [String(r.id), text(r.name)]));
  const nameOf = (id: string) => names.get(id) ?? id;
  const held = new Set(base.heldFactors);

  // A step is an account that opened through a path. (Only a seed has no path,
  // and runScenario never seeds the user's own fixpoint.)
  const order = base.recovered
    .filter((r) => r.via !== null)
    .sort((a, b) => a.round - b.round || byId(a.id, b.id));
  const stepOf = new Map(order.map((r, i) => [r.id, { step: i + 1, round: r.round }]));

  const rows = await q(VIA_NEEDS, { steps: order.map((r) => ({ account: r.id, via: r.via })) });
  /** account -> path node -> its needs. Two paths may carry the same id. */
  const paths = new Map<string, Map<string, Record<string, unknown>[]>>();
  for (const row of rows) {
    const account = String(row.account);
    const own = paths.get(account) ?? new Map<string, Record<string, unknown>[]>();
    paths.set(account, own);
    const needs = own.get(String(row.path)) ?? [];
    own.set(String(row.path), [...needs, row]);
  }

  const steps: SheetStep[] = order.map(({ id, round }) => {
    const met = (need: Record<string, unknown>) =>
      need.type === 'Factor'
        ? held.has(String(need.id))
        : need.type === 'Account' && (stepOf.get(String(need.id))?.round ?? round) < round;
    const needs = [...(paths.get(id)?.values() ?? [])].find((n) => n.every(met));
    if (!needs) throw new Error(`break-glass: no open path for ${id}; run the scenario again`);

    const methods = needs
      .sort(
        (a, b) =>
          (a.type === b.type ? 0 : a.type === 'Factor' ? -1 : 1) || byId(String(a.id), String(b.id)),
      )
      .map((need): SheetMethod => {
        const needId = String(need.id);
        if (need.type === 'Account') {
          return { type: 'account', name: nameOf(needId), step: stepOf.get(needId)!.step };
        }
        const kind = text(need.kind);
        const location = text(need.location);
        return {
          type: 'factor',
          name: text(need.name) ?? needId,
          ...(kind !== undefined && { kind }),
          ...(location !== undefined && { location }),
        };
      });
    const step = stepOf.get(id)!.step;
    const how = methods.map((m) => (m.location === undefined ? m.name : `${m.name} (${m.location})`)).join(' + ');
    return { step, round, account: nameOf(id), methods, line: `${step}. ${nameOf(id)} via ${how}` };
  });

  return {
    steps,
    notRecoverable: base.explanations.map((e) => ({ account: nameOf(e.account), reason: e.status })),
  };
}
