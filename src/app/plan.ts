/** Relate's plan (EXPLAIN or PROFILE) as indented text. An unknown shape is shown as JSON. */

interface Operator {
  operator: string;
  details?: string;
  actual?: { rows?: number; db_hits?: number; total_time_ms?: number } | null;
  children?: Operator[];
}

const isOperator = (value: unknown): value is Operator =>
  typeof value === 'object' && value !== null && typeof (value as Operator).operator === 'string';

export function formatPlan(plan: unknown): string {
  const root = (plan as { root?: unknown } | null | undefined)?.root;
  if (!isOperator(root)) return JSON.stringify(plan, null, 2) ?? 'The engine returned no plan.';

  const lines: string[] = [];
  const walk = (node: Operator, depth: number) => {
    const indent = '  '.repeat(depth);
    lines.push(`${indent}${node.operator}${node.details ? `  ${node.details}` : ''}`);
    const a = node.actual;
    if (a) {
      const time = typeof a.total_time_ms === 'number' ? `, ${a.total_time_ms.toFixed(3)} ms` : '';
      lines.push(`${indent}    rows ${a.rows ?? '?'}, db hits ${a.db_hits ?? '?'}${time}`);
    }
    for (const child of node.children ?? []) if (isOperator(child)) walk(child, depth + 1);
  };
  walk(root, 0);
  return lines.join('\n');
}
