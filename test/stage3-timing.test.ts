/**
 * Stage 3 timing on the demo persona: the advisor and the SPOF ranking, 3 runs
 * each. Node only; the browser adds a message round trip per query, so the
 * statement counts are reported too. Numbers: docs/semantics.md.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { advise } from '../src/core/advisor';
import type { Query } from '../src/core/model';
import { PRESETS, runScenario } from '../src/core/scenarios';
import { rankSpof } from '../src/core/spof';
import { load, openMemoryDb, toQuery } from './helpers/relate';
import { timingGraph } from './helpers/timing-graph';

const RUNS = 3;

describe('Stage 3 timing', () => {
  it('reports advisor and SPOF times on the persona', async () => {
    const db = await openMemoryDb();
    load(db, readFileSync(new URL('../seed/persona.cypher', import.meta.url), 'utf8'));
    let statements = 0;
    const counted = (inner: Query): Query => (cypher, params) => {
      statements++;
      return inner(cypher, params);
    };
    const q = counted(toQuery(db));
    const openScratch = async () => {
      const scratch = await openMemoryDb();
      return { query: counted(toQuery(scratch)), close: () => scratch.free() };
    };

    const measure = async (run: () => Promise<unknown>) => {
      const ms: string[] = [];
      let count = 0;
      for (let i = 0; i < RUNS; i++) {
        statements = 0;
        const start = performance.now();
        await run();
        ms.push((performance.now() - start).toFixed(0));
        count = statements;
      }
      return { ms, count, text: `${ms.join(' / ')} ms, ${count} statements` };
    };

    for (const { id, scenario } of [{ id: 'no_loss', scenario: {} }, ...PRESETS]) {
      const base = await runScenario(q, scenario);
      const scenarioTime = await measure(() => runScenario(q, scenario));
      let scored = 0;
      const advisorTime = await measure(async () => {
        scored = (await advise(q, openScratch, scenario)).scored;
      });
      const spofTime = await measure(() => rankSpof(q, base));
      console.log(
        `${id}: ${base.locked.length} locked, ${base.rounds} rounds\n` +
          `  runScenario: ${scenarioTime.text}\n` +
          `  advise (${scored} candidates): ${advisorTime.text}\n` +
          `  rankSpof: ${spofTime.text}`,
      );
      expect(Math.max(...scenarioTime.ms.map(Number))).toBeLessThan(1000); // AC3
    }
  }, 60_000);

  // The advisor's cost grows with locked accounts x rounds. Worst case: the root
  // of the 30-round chain is lost, so every account is locked and fixes are deep.
  it('reports the advisor time on the 30-round timing graph (1 run)', async () => {
    const db = await openMemoryDb();
    load(db, timingGraph().script);
    const openScratch = async () => {
      const scratch = await openMemoryDb();
      return { query: toQuery(scratch), close: () => scratch.free() };
    };
    const start = performance.now();
    const advice = await advise(toQuery(db), openScratch, { factors: ['factor-0', 'factor-lost'] });
    console.log(
      `timing graph: ${advice.before} locked, advise (${advice.scored} candidates): ${(performance.now() - start).toFixed(0)} ms`,
    );
    // acct-24 needs factor-0 too, so one path on acct-0 opens accounts 0 to 23 only.
    expect(advice.fixes[0]).toMatchObject({ target: 'acct-0', after: 6 });
  }, 60_000);
});
