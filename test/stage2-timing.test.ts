/**
 * Stage 2 timing on the G2 timing graph (30 accounts, 30 productive rounds: a
 * worst case, the persona needs far fewer). AC3: a toggle updates in under 1 s.
 * Node only; the browser adds a message round trip per query (docs/relate-notes.md).
 */
import { describe, expect, it } from 'vitest';
import type { Query } from '../src/core/model';
import { runScenario } from '../src/core/scenarios';
import { rankSpof } from '../src/core/spof';
import { openMemoryDb, rows } from './helpers/relate';
import { timingGraph } from './helpers/timing-graph';

describe('Stage 2 timing', () => {
  it('runScenario stays under 1 s; SPOF time is reported', async () => {
    const db = await openMemoryDb();
    db.executeScript(timingGraph().script);
    const q: Query = async (cypher, params) => rows(db, cypher, params);

    let t = performance.now();
    const result = await runScenario(q, { factors: ['factor-0', 'factor-lost'] });
    const scenarioMs = performance.now() - t;
    expect(result.rounds).toBe(0); // factor-0 opens account 0, the root of the chain

    t = performance.now();
    const full = await runScenario(q, { factors: ['factor-lost'] });
    const fullMs = performance.now() - t;
    expect(full.rounds).toBe(30);

    t = performance.now();
    const spof = await rankSpof(q, full);
    const spofMs = performance.now() - t;
    expect(spof[0]).toMatchObject({ type: 'Factor', id: 'factor-0', impact: 30 });

    console.log(
      `runScenario (lose factor-0): ${scenarioMs.toFixed(0)} ms; ` +
        `runScenario (30 rounds): ${fullMs.toFixed(0)} ms; rankSpof: ${spofMs.toFixed(0)} ms`,
    );
    expect(fullMs).toBeLessThan(1000);
    // rankSpof (54 fixpoints, only reported) can pass vitest's default 5 s on a slow or busy machine.
  }, 60_000);
});
