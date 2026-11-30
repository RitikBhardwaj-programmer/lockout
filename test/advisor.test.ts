/**
 * FR7 / AC6 against REAL Relate WASM. Checks:
 *  1. hand-worked expectations (fixtures/advisor-expected.ts, persona-expected.ts),
 *  2. each before -> after count re-worked by the JS oracle, with the fix added in JS,
 *  3. brute force: no single added path wins back more than the first fix,
 *  4. the saved graph is never written to.
 */
import type { RelateDb } from '@relate/relate-wasm';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { advise, FIX_KINDS, type Fix, type ScratchDb } from '../src/core/advisor';
import type { Query } from '../src/core/model';
import { PRESETS, runScenario, type Scenario } from '../src/core/scenarios';
import { ADVISOR_CASES, ADVISOR_MAIL_ALTERNATIVES } from './fixtures/advisor-expected';
import { PERSONA_PRESETS } from './fixtures/persona-expected';
import { dumpGraph, oracleRounds, randomGraph, toCypher, type Graph } from './helpers/oracle';
import { load, openMemoryDb, rows, toQuery } from './helpers/relate';

const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

async function openScratch(): Promise<ScratchDb> {
  const db = await openMemoryDb();
  return { query: toQuery(db), close: () => db.free() };
}

async function loaded(script: string): Promise<{ db: RelateDb; q: Query }> {
  const db = await openMemoryDb();
  load(db, script);
  return { db, q: toQuery(db) };
}

/** Everything in a database, so a test can prove nothing changed. */
function snapshot(db: RelateDb): string {
  const nodes = rows(db, 'MATCH (n) RETURN elementId(n) AS id, labels(n) AS labels, properties(n) AS props');
  const edges = rows(db, 'MATCH (a)-[r]->(b) RETURN elementId(a) AS a, type(r) AS t, elementId(b) AS b, properties(r) AS props');
  const sort = (list: unknown[]) => list.map((x) => JSON.stringify(x)).sort();
  return JSON.stringify([sort(nodes), sort(edges)]);
}

/** The locked count with the fix added, by the oracle: no Cypher involved. */
function oracleAfter(graph: Graph, fix: Pick<Fix, 'kind' | 'target'>, lostFactors: string[], excluded: string[]): string[] {
  const added: Graph = {
    accounts: [...graph.accounts],
    factors: [...graph.factors, 'oracle-factor'],
    paths: [...graph.paths],
  };
  if (fix.kind === 'second_email') {
    added.accounts.push('oracle-email');
    added.paths.push(
      { id: 'oracle-path', account: fix.target, needs: ['Account:oracle-email'] },
      { id: 'oracle-email-path', account: 'oracle-email', needs: ['Factor:oracle-factor'] },
    );
  } else {
    added.paths.push({ id: 'oracle-path', account: fix.target, needs: ['Factor:oracle-factor'] });
  }
  const open = oracleRounds(added, { lostFactors, excluded });
  return graph.accounts.filter((a) => !open.has(a));
}

describe('advisor: hand-worked fixture', () => {
  let db: RelateDb;
  let q: Query;
  beforeAll(async () => {
    ({ db, q } = await loaded(file('./fixtures/advisor.cypher')));
  });

  it.each(ADVISOR_CASES)('$name', async ({ scenario, before, fixes, unfixable, scored }) => {
    const advice = await advise(q, openScratch, scenario);
    expect(advice.before).toBe(before);
    expect(advice.fixes.map((f) => [f.kind, f.target, f.after, f.regained])).toEqual(fixes);
    expect(advice.unfixable).toEqual(unfixable);
    expect(advice.scored).toBe(scored);
    for (const f of advice.fixes) {
      expect(f.before).toBe(before);
      expect(f.after).toBeLessThan(f.before);
      expect(f.before - f.after).toBe(f.regained.length);
    }
  });

  it('lists the candidates with the same result as alternatives, with names', async () => {
    const advice = await advise(q, openScratch, { locations: ['phone', 'home'] });
    expect(advice.fixes[0]!.alternatives.map((a) => `${a.kind}:${a.target}`)).toEqual(ADVISOR_MAIL_ALTERNATIVES);
    expect(advice.fixes.map((f) => f.targetName)).toEqual(['Mail', 'Bank', 'Orphan']);
  });

  it('never writes to the saved graph, and leaves no fix behind in the scratch copy', async () => {
    const before = snapshot(db);
    const sent: string[] = [];
    const watched: Query = (cypher, params) => {
      sent.push(cypher);
      return q(cypher, params);
    };
    let closed = 0;
    let left: Record<string, unknown>[] = [];
    let keys: unknown[] = [];
    await advise(
      watched,
      async () => {
        const scratch = await openMemoryDb();
        return {
          query: toQuery(scratch),
          close: () => {
            left = rows(scratch, 'MATCH (n) WHERE n.scratchFix = true RETURN n.id AS id');
            keys = rows(scratch, 'MATCH (n) UNWIND keys(n) AS k RETURN DISTINCT k').map((r) => r.k);
            closed++;
            scratch.free();
          },
        };
      },
      { locations: ['phone', 'home'] },
    );
    expect(snapshot(db)).toBe(before);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((c) => /\b(CREATE|MERGE|SET|DELETE|REMOVE|DROP)\b/i.test(c))).toEqual([]);
    expect(closed).toBe(1);
    expect(left).toEqual([]);
    // Names stay behind: only what decides recoverability is copied.
    expect(keys.sort()).toEqual(['id', 'location', 'role', 'scratchKey']);
  });

  it('refuses a scratch database that is not empty, such as the saved one', async () => {
    const before = snapshot(db);
    let closed = false;
    const wrong = async () => ({ query: q, close: () => void (closed = true) });
    await expect(advise(q, wrong, { locations: ['phone'] })).rejects.toThrow(/not empty/);
    expect(closed).toBe(true);
    expect(snapshot(db)).toBe(before);
  });

  it('closes the scratch database when a statement fails', async () => {
    let closed = false;
    const failing = async () => {
      const scratch = await openScratch();
      const query: Query = (cypher, params) =>
        cypher.includes('scratchFix') ? Promise.reject(new Error('boom')) : scratch.query(cypher, params);
      return { query, close: () => void (closed = true) };
    };
    await expect(advise(q, failing, { locations: ['phone', 'home'] })).rejects.toThrow('boom');
    expect(closed).toBe(true);
  });

  it('opens no scratch database when there is nothing to fix', async () => {
    const empty = await openMemoryDb();
    const never = () => Promise.reject(new Error('should not open'));
    await expect(advise(toQuery(empty), never, {})).resolves.toEqual({ before: 0, fixes: [], unfixable: [], scored: 0 });
  });
});

describe('advisor: graphs that could be copied wrongly', () => {
  it('handles a graph with no path and no factor at all', async () => {
    const { q } = await loaded(`CREATE (:Account {id:'only', name:'Only'});`);
    const advice = await advise(q, openScratch, {});
    expect(advice.fixes.map((f) => [f.target, f.before, f.after])).toEqual([['only', 1, 0]]);
  });

  it('keeps unmet needs, shared ids and ids that look like fix ids', async () => {
    const { q } = await loaded(file('./fixtures/core.cypher'));
    // A need on a node of another label is never met; the copy must not drop it,
    // or the path would open on its other need (f2, which is held).
    // 'fix:factor' is taken by a factor that the scenario loses by id.
    await q(`MATCH (f:Factor {id:'f2'})
      CREATE (:Account {id:'odd', name:'Odd'})-[:HAS_PATH]->(p:RecoveryPath {id:'odd.p1'}),
        (p)-[:NEEDS]->(f), (p)-[:NEEDS]->(:Note {id:'n'})`);
    await q(`CREATE (:Factor {id:'fix:factor', name:'Taken id', kind:'password', location:'memory'})`);
    const scenario = { factors: ['f1', 'fix:factor'] };
    const base = await runScenario(q, scenario);
    expect(base.locked).toContain('odd');

    const advice = await advise(q, openScratch, scenario);
    expect(advice.before).toBe(base.locked.length);
    expect(advice.fixes.length).toBe(3);
  });
});

describe('advisor: demo persona', () => {
  let db: RelateDb;
  let q: Query;
  let graph: Graph;
  beforeAll(async () => {
    ({ db, q } = await loaded(file('../seed/persona.cypher')));
    graph = dumpGraph(db);
  });

  it.each(PRESETS.map((p) => p.id))('preset %s: up to 3 fixes, each count confirmed by the oracle', async (id) => {
    const { scenario } = PRESETS.find((p) => p.id === id)!;
    const expected = PERSONA_PRESETS[id]!;
    const before = snapshot(db);
    const base = await runScenario(q, scenario);
    const advice = await advise(q, openScratch, scenario);

    expect(advice.fixes.map((f) => [f.target, f.after, f.regained])).toEqual(expected.fixes);
    expect(advice.unfixable).toEqual(base.excluded);
    for (const fix of advice.fixes) {
      expect(fix.kind).toBe('backup_codes');
      // Every listed kind and target, not only the first.
      for (const ref of [fix, ...fix.alternatives]) {
        const locked = oracleAfter(graph, ref, base.lostFactors, base.excluded);
        expect(base.locked.filter((a) => !locked.includes(a))).toEqual(fix.regained);
        expect(locked.length).toBe(fix.after);
      }
    }
    expect(snapshot(db)).toBe(before);
  });

  it('answers when every factor is removed', async () => {
    const scenario: Scenario = { factors: graph.factors };
    const advice = await advise(q, openScratch, scenario);
    expect(advice.before).toBe(graph.accounts.length);
    expect(advice.fixes.length).toBe(3);
    for (const fix of advice.fixes) {
      expect(fix.after).toBe(oracleAfter(graph, fix, graph.factors, []).length);
      expect(fix.after).toBeLessThan(fix.before);
    }
  });
});

describe('advisor: random graphs against brute force', () => {
  let db: RelateDb;
  beforeAll(async () => {
    db = await openMemoryDb();
  });

  const SEEDS = Array.from({ length: 30 }, (_, i) => i + 1);

  it.each(SEEDS)('seed %i', async (seed) => {
    rows(db, 'MATCH (n) DETACH DELETE n');
    const graph = randomGraph(seed);
    load(db, toCypher(graph));
    const q = toQuery(db);
    const lostFactors = graph.factors.filter((_, i) => (seed >> i) & 1);
    const scenario: Scenario =
      seed % 3 === 0
        ? { factors: lostFactors, takeover: [graph.accounts[seed % graph.accounts.length]!] }
        : { factors: lostFactors };
    const base = await runScenario(q, scenario);
    const advice = await advise(q, openScratch, scenario);

    // Brute force over every kind on every account, excluded and recoverable ones too.
    const gains = graph.accounts.flatMap((target) =>
      FIX_KINDS.map((kind) => base.locked.length - oracleAfter(graph, { kind, target }, lostFactors, base.excluded).length),
    );
    const best = Math.max(0, ...gains);
    expect(advice.fixes[0]?.regained.length ?? 0).toBe(best);
    expect(advice.fixes.length).toBeLessThanOrEqual(3);

    for (const fix of advice.fixes) {
      const locked = oracleAfter(graph, fix, lostFactors, base.excluded);
      expect(fix.after).toBe(locked.length);
      expect(fix.regained).toEqual(base.locked.filter((a) => !locked.includes(a)));
    }
    // No listed fix is covered by another one.
    for (const a of advice.fixes) {
      for (const b of advice.fixes) {
        if (a !== b) expect(a.regained.every((id) => b.regained.includes(id))).toBe(false);
      }
    }
  });
});
