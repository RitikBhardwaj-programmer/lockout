/** Gate G2, part 2: 30 fixpoint rounds on a persona-sized graph take under 1 s. */
import type { RelateDb } from '@relate/relate-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { openMemoryDb, rows } from './helpers/relate';
import { ROUND_QUERIES, TIMING_ACCOUNTS, timingGraph } from './helpers/timing-graph';

const ROUNDS = 30;
const LIMIT_MS = 1000;

describe('G2: fixpoint timing in Relate WASM', () => {
  const graph = timingGraph();
  let db: RelateDb;

  beforeAll(async () => {
    db = await openMemoryDb();
    for (const json of db.executeScript(graph.script, null)) {
      expect(JSON.parse(json).error).toBeNull();
    }
    rows(db, 'CREATE CONSTRAINT account_id IF NOT EXISTS FOR (a:Account) REQUIRE a.id IS UNIQUE');
  });

  it('builds a persona-sized graph', () => {
    const [counts] = rows(db, `RETURN COUNT { (:Account) } AS accounts, COUNT { (:RecoveryPath) } AS paths,
      COUNT { ()-[:NEEDS]->() } AS needs`);
    expect(counts).toEqual({ accounts: TIMING_ACCOUNTS, paths: graph.paths, needs: graph.needs });
    expect(TIMING_ACCOUNTS).toBeGreaterThanOrEqual(24);
  });

  it.each(Object.entries(ROUND_QUERIES))(`runs ${ROUNDS} rounds under ${LIMIT_MS} ms: %s`, (name, cypher) => {
    const available = new Set(graph.available);
    const added: number[] = [];
    const started = performance.now();
    for (let round = 0; round < ROUNDS; round++) {
      const found = rows(db, cypher, { available: [...available] });
      for (const row of found) available.add(row.id as string);
      added.push(found.length);
    }
    const total = performance.now() - started;

    console.log(
      `[G2] ${name}: ${ROUNDS} rounds in ${total.toFixed(1)} ms (${(total / ROUNDS).toFixed(2)} ms per round)`,
    );
    // The chain opens one account per round, so every round does real work.
    expect(added).toEqual(Array(ROUNDS).fill(1));
    expect(total).toBeLessThan(LIMIT_MS);
  });

  it(`fallback: one one-hop read and a JS loop gives the same rounds`, () => {
    const started = performance.now();
    const edges = rows(db, `MATCH (a:Account)-[:HAS_PATH]->(p)
      OPTIONAL MATCH (p)-[:NEEDS]->(n)
      RETURN a.id AS account, p.id AS path, collect(n.id) AS needs`);
    const available = new Set(graph.available);
    let rounds = 0;
    for (;;) {
      const open = edges.filter(
        (e) => !available.has(e.account as string) && (e.needs as string[]).every((n) => available.has(n)),
      );
      if (open.length === 0) break;
      for (const e of open) available.add(e.account as string);
      rounds++;
    }
    const total = performance.now() - started;
    console.log(`[G2] JS fallback: ${rounds} rounds in ${total.toFixed(1)} ms`);
    expect(rounds).toBe(ROUNDS);
    expect(total).toBeLessThan(LIMIT_MS);
  });
});
