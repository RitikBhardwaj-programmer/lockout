/**
 * FR6: single points of failure. For each held factor and recoverable account,
 * lose only that item, re-run the fixpoint in Relate, and count the OTHER
 * accounts that stop being recoverable. Items no path needs cannot matter, so
 * they are skipped without a query (impact 0).
 */
import { byId, CYPHER, type NodeType, type Query } from './model';
import { fixpoint } from './recover';
import type { ScenarioResult } from './scenarios';

export interface SpofItem {
  type: NodeType;
  id: string;
  impact: number;
  /** The other accounts lost with it, sorted. */
  lost: string[];
}

type Base = Pick<ScenarioResult, 'heldFactors' | 'excluded' | 'recovered'>;

/** Impact > 0 only. Order: impact desc, factors before accounts, then id. */
export async function rankSpof(q: Query, base: Base): Promise<SpofItem[]> {
  const before = base.recovered.map((r) => r.id);
  const held = new Set(base.heldFactors);
  const recovered = new Set(before);
  const needed = (await q(CYPHER.neededItems))
    .map((r) => ({ type: String(r.type), id: String(r.id) }))
    .filter((n) => (n.type === 'Factor' ? held.has(n.id) : n.type === 'Account' && recovered.has(n.id)))
    .sort((a, b) => byId(`${a.type}:${a.id}`, `${b.type}:${b.id}`));

  const items: SpofItem[] = [];
  for (const item of needed) {
    const after =
      item.type === 'Factor'
        ? await fixpoint(q, { factors: base.heldFactors.filter((f) => f !== item.id), excluded: base.excluded })
        : await fixpoint(q, { factors: base.heldFactors, excluded: [...base.excluded, item.id] });
    const still = new Set(after.recovered.map((r) => r.id));
    const lost = before.filter((id) => !still.has(id) && !(item.type === 'Account' && id === item.id)).sort(byId);
    if (lost.length > 0) items.push({ type: item.type as NodeType, id: item.id, impact: lost.length, lost });
  }

  return items.sort(
    (a, b) =>
      b.impact - a.impact ||
      (a.type === b.type ? 0 : a.type === 'Factor' ? -1 : 1) ||
      byId(a.id, b.id),
  );
}
