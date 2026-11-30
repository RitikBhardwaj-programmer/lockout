/**
 * A persona-sized graph for gate G2 timing only. It is not the demo persona and
 * not a Stage 2 fixture. Account 0 recovers through a factor; account i recovers
 * through account i-1 plus a factor, so a fixpoint adds one account per round.
 * Every account also has two paths that never open: one needs a lost factor, one
 * needs a later account.
 */
export const TIMING_ACCOUNTS = 30;
export const TIMING_FACTORS = 24;

const accountId = (i: number) => `acct-${i}`;
const factorId = (i: number) => `factor-${i}`;

export function timingGraph(): { script: string; available: string[]; paths: number; needs: number } {
  const statements: string[] = [];
  for (let i = 0; i < TIMING_ACCOUNTS; i++) {
    statements.push(`CREATE (:Account {id:'${accountId(i)}', name:'Account ${i}'})`);
  }
  for (let i = 0; i < TIMING_FACTORS; i++) statements.push(`CREATE (:Factor {id:'${factorId(i)}'})`);
  statements.push("CREATE (:Factor {id:'factor-lost'})");

  let paths = 0;
  let needs = 0;
  const path = (account: number, targets: string[]) => {
    const matches = targets.map((id, i) => `(n${i} {id:'${id}'})`).join(', ');
    const edges = targets.map((_, i) => `(p)-[:NEEDS]->(n${i})`).join(', ');
    statements.push(
      `MATCH (a:Account {id:'${accountId(account)}'}), ${matches} ` +
        `CREATE (a)-[:HAS_PATH]->(p:RecoveryPath {id:'path-${paths}'}), ${edges}`,
    );
    paths++;
    needs += targets.length;
  };

  for (let i = 0; i < TIMING_ACCOUNTS; i++) {
    const factor = factorId(i % TIMING_FACTORS);
    path(i, i === 0 ? [factor] : [accountId(i - 1), factor]);
    path(i, [factor, 'factor-lost']);
    path(i, [accountId((i + 7) % TIMING_ACCOUNTS), factorId((i + 3) % TIMING_FACTORS), 'factor-lost']);
  }

  return {
    script: `${statements.join(';\n')};`,
    available: Array.from({ length: TIMING_FACTORS }, (_, i) => factorId(i)),
    paths,
    needs,
  };
}

/** Stand-in round queries: accounts not yet in $available that have an open path. */
export const ROUND_QUERIES = {
  notExists: `MATCH (a:Account) WHERE NOT a.id IN $available
    AND EXISTS { MATCH (a)-[:HAS_PATH]->(p) WHERE NOT EXISTS { MATCH (p)-[:NEEDS]->(n) WHERE NOT n.id IN $available } }
    RETURN a.id AS id`,
  allComprehension: `MATCH (a:Account)-[:HAS_PATH]->(p) WHERE NOT a.id IN $available
    AND all(x IN [(p)-[:NEEDS]->(n) | n.id] WHERE x IN $available)
    RETURN DISTINCT a.id AS id`,
  countSubquery: `MATCH (a:Account)-[:HAS_PATH]->(p) WHERE NOT a.id IN $available
    AND COUNT { MATCH (p)-[:NEEDS]->(n) WHERE NOT n.id IN $available } = 0
    RETURN DISTINCT a.id AS id`,
} as const;
