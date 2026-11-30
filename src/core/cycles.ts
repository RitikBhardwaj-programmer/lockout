/**
 * FR4: lockout cycles. Edge A -> B when blocked account A has a path whose
 * missing needs are only blocked accounts, B among them. A cycle is a strongly
 * connected group of 2+ accounts, or one account with an edge to itself.
 * Lost and taken-over accounts are not "blocked", so they break edges.
 */
import { byId } from './model';
import type { Explanation } from './recover';

type Blocked = Pick<Explanation, 'account' | 'status' | 'paths'>;

/** Cycles sorted inside and by their first id. */
export function findCycles(explanations: Blocked[]): string[][] {
  const blocked = new Set(explanations.filter((e) => e.status === 'blocked').map((e) => e.account));
  const edges = new Map<string, Set<string>>();
  for (const e of explanations) {
    if (!blocked.has(e.account)) continue;
    const out = new Set<string>();
    for (const path of e.paths) {
      const onlyBlockedAccounts =
        path.missing.length > 0 && path.missing.every((m) => m.type === 'Account' && blocked.has(m.id));
      if (onlyBlockedAccounts) for (const m of path.missing) out.add(m.id);
    }
    edges.set(e.account, out);
  }
  return stronglyConnected(edges)
    .filter((group) => group.length > 1 || edges.get(group[0]!)!.has(group[0]!))
    .map((group) => group.sort(byId))
    .sort((a, b) => byId(a[0]!, b[0]!));
}

/** Tarjan's algorithm, iterative so a long chain cannot overflow the stack. */
function stronglyConnected(edges: Map<string, Set<string>>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const groups: string[][] = [];
  let next = 0;

  for (const start of [...edges.keys()].sort(byId)) {
    if (index.has(start)) continue;
    const work: { node: string; children: string[]; i: number }[] = [];
    const visit = (node: string) => {
      index.set(node, next);
      low.set(node, next);
      next++;
      stack.push(node);
      onStack.add(node);
      work.push({ node, children: [...(edges.get(node) ?? [])].sort(byId), i: 0 });
    };
    visit(start);
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      if (frame.i < frame.children.length) {
        const child = frame.children[frame.i++]!;
        if (!index.has(child)) visit(child);
        else if (onStack.has(child)) low.set(frame.node, Math.min(low.get(frame.node)!, index.get(child)!));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!));
      if (low.get(frame.node) === index.get(frame.node)) {
        const group: string[] = [];
        let member: string;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          group.push(member);
        } while (member !== frame.node);
        groups.push(group);
      }
    }
  }
  return groups;
}
