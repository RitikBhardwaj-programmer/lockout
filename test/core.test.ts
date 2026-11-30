/**
 * Stage 2: recoverability, explanations, cycles, scenarios and single points of
 * failure, against REAL Relate WASM. Three independent checks:
 *  1. hand-checked expectations (test/fixtures/expected.ts),
 *  2. a JS oracle with two different algorithms (test/helpers/oracle.ts),
 *  3. brute force for the SPOF ranking.
 */
import type { RelateDb } from '@relate/relate-wasm';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { findCycles } from '../src/core/cycles';
import type { Query } from '../src/core/model';
import { explain, fixpoint } from '../src/core/recover';
import { PRESETS, runScenario } from '../src/core/scenarios';
import { rankSpof } from '../src/core/spof';
import {
  CORE_ACCOUNTS,
  CORE_CASES,
  CORE_EXPLAIN_LOSE_F1,
  CORE_FACTORS,
  CORE_SPOF_BASELINE,
  CORE_TAKEOVER,
  PRESET_ACCOUNTS,
  PRESET_LOCKED,
  PRESET_LOST_FACTORS,
  PRESET_TAKEOVER_REACH,
  type Rounds,
} from './fixtures/expected';
import { dumpGraph, isClosed, oracleRounds, oracleTarski, randomGraph, toCypher, type Graph } from './helpers/oracle';
import { openMemoryDb, rows } from './helpers/relate';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

function load(db: RelateDb, script: string): void {
  for (const json of db.executeScript(script)) {
    const { error } = JSON.parse(json) as { error: string | null };
    if (error !== null) throw new Error(error);
  }
}

const toQuery = (db: RelateDb): Query => async (cypher, params) => rows(db, cypher, params);

const roundsOf = (recovered: { id: string; round: number }[]): Rounds =>
  Object.fromEntries(recovered.map((r) => [r.id, r.round]));

const ref = (item: { type: string; id: string }) => `${item.type}:${item.id}`;

/** Oracle impact of losing one item, by brute force. */
function bruteSpof(graph: Graph, lostFactors: string[] = []): [string, number][] {
  const base = oracleRounds(graph, { lostFactors });
  const out: [string, number][] = [];
  const factors = graph.factors.filter((f) => !lostFactors.includes(f));
  for (const f of factors) {
    const after = oracleRounds(graph, { lostFactors: [...lostFactors, f] });
    out.push([`Factor:${f}`, [...base.keys()].filter((a) => !after.has(a)).length]);
  }
  for (const a of base.keys()) {
    const after = oracleRounds(graph, { lostFactors, excluded: [a] });
    out.push([`Account:${a}`, [...base.keys()].filter((x) => x !== a && !after.has(x)).length]);
  }
  return out.filter(([, n]) => n > 0).sort(spofOrder);
}

function spofOrder([ra, na]: [string, number], [rb, nb]: [string, number]): number {
  if (na !== nb) return nb - na;
  const fa = ra.startsWith('Factor:') ? 0 : 1;
  const fb = rb.startsWith('Factor:') ? 0 : 1;
  if (fa !== fb) return fa - fb;
  return ra < rb ? -1 : ra > rb ? 1 : 0;
}

describe('core fixture', () => {
  let db: RelateDb;
  let q: Query;
  let graph: Graph;

  beforeAll(async () => {
    db = await openMemoryDb();
    load(db, fixture('core.cypher'));
    q = toQuery(db);
    graph = dumpGraph(db);
  });

  it('loads every account and factor of the fixture', () => {
    expect(graph.accounts).toEqual([...CORE_ACCOUNTS].sort());
    expect(graph.factors).toEqual([...CORE_FACTORS].sort());
  });

  describe.each(CORE_CASES)('$name', ({ lost, rounds, via, cycles }) => {
    it('the hand-checked rounds agree with the oracle and form a closed set', () => {
      expect(Object.fromEntries(oracleRounds(graph, { lostFactors: lost }))).toEqual(rounds);
      // 27 accounts is too many for oracleTarski; random graphs below use it.
      expect(isClosed(graph, { lostFactors: lost }, new Set(Object.keys(rounds)))).toBe(true);
    });

    it('fixpoint gives the expected rounds and paths', async () => {
      const factors = CORE_FACTORS.filter((f) => !lost.includes(f));
      const result = await fixpoint(q, { factors });
      expect(roundsOf(result.recovered)).toEqual(rounds);
      for (const [account, path] of Object.entries(via ?? {})) {
        expect(result.recovered.find((r) => r.id === account)?.via).toBe(path);
      }
      expect(result.rounds).toBe(Math.max(0, ...Object.values(rounds)));
    });

    it('runScenario gives the expected locked set and cycles', async () => {
      const result = await runScenario(q, { factors: lost });
      expect(result.lostFactors).toEqual([...lost].sort());
      expect(roundsOf(result.recovered)).toEqual(rounds);
      expect(result.locked).toEqual(CORE_ACCOUNTS.filter((a) => !(a in rounds)).sort());
      expect(result.cycles).toEqual(cycles);
    });

    it('every blocked path names what is missing (or is flagged empty)', async () => {
      const result = await runScenario(q, { factors: lost });
      expect(result.explanations.map((e) => e.account)).toEqual(result.locked);
      for (const e of result.explanations) {
        if (e.status === 'no_paths') expect(e.paths).toEqual([]);
        for (const p of e.paths) {
          if (e.status === 'blocked') expect(p.empty || p.missing.length > 0).toBe(true);
          expect(p.empty).toBe(p.needs === 0);
        }
      }
    });
  });

  it('explains each path of an unrecoverable account (lose f1)', async () => {
    const factors = CORE_FACTORS.filter((f) => f !== 'f1');
    const { recovered } = await fixpoint(q, { factors });
    const explanations = await explain(q, {
      factors,
      recovered: recovered.map((r) => r.id),
      excluded: [],
      takenOver: [],
    });
    for (const [account, expected] of Object.entries(CORE_EXPLAIN_LOSE_F1)) {
      const e = explanations.find((x) => x.account === account);
      expect(e, account).toBeDefined();
      expect(e!.status).toBe(expected.status);
      expect(Object.fromEntries(e!.paths.map((p) => [p.id, p.missing.map(ref)]))).toEqual(expected.paths);
      expect(e!.paths.filter((p) => p.empty).map((p) => p.id)).toEqual('empty' in expected ? expected.empty : []);
    }
  });

  it('takeover: the attacker reach and the user side', async () => {
    const result = await runScenario(q, { takeover: ['mail'] });
    expect(result.takenOver).toEqual(CORE_TAKEOVER.takenOver);
    expect(result.takeoverReach).toEqual(CORE_TAKEOVER.reach);
    expect(roundsOf(result.recovered)).toEqual(CORE_TAKEOVER.rounds);
    expect(result.cycles).toEqual(CORE_TAKEOVER.cycles);
    const status = Object.fromEntries(result.explanations.map((e) => [e.account, e.status]));
    expect(status).toMatchObject({ mail: 'taken_over', bank: 'taken_over', shop: 'taken_over', safe: 'blocked' });
    // The oracle: attacker = seeds only, no factors.
    const reach = oracleRounds(graph, { seeds: ['mail'], factors: [] });
    expect([...reach.keys()].filter((a) => a !== 'mail').sort()).toEqual(CORE_TAKEOVER.reach);
  });

  it('a manually lost account is excluded and labelled lost', async () => {
    const result = await runScenario(q, { accounts: ['chainA'] });
    expect(result.lostAccounts).toEqual(['chainA']);
    expect(result.locked).toEqual(expect.arrayContaining(['chainA', 'chainB', 'chainC']));
    expect(result.explanations.find((e) => e.account === 'chainA')?.status).toBe('lost');
  });

  it('single points of failure match the hand ranking and brute force', async () => {
    const result = await runScenario(q, {});
    const ranking = await rankSpof(q, result);
    const got = ranking.map((s) => [ref(s), s.impact] as [string, number]);
    expect(got).toEqual(CORE_SPOF_BASELINE);
    expect(got).toEqual(bruteSpof(graph));
    expect(ranking.find((s) => s.id === 'top')?.lost).toEqual(['bottom', 'left', 'right']);
  });

  it('single points of failure under a scenario match brute force', async () => {
    const result = await runScenario(q, { factors: ['f3'] });
    const got = (await rankSpof(q, result)).map((s) => [ref(s), s.impact] as [string, number]);
    expect(got).toEqual(bruteSpof(graph, ['f3']));
  });

  it('a factor and an account with the same id stay apart', async () => {
    const result = await runScenario(q, {});
    expect(result.recovered.map((r) => r.id)).toContain('clash');
    expect(result.locked).toEqual(expect.arrayContaining(['f2', 'clash2']));
  });

  it('a need on a node without an id is never met (null is not "nothing missing")', async () => {
    load(
      db,
      "CREATE (:Account {id:'noid'})-[:HAS_PATH]->(p:RecoveryPath {id:'noid.p1'})-[:NEEDS]->(:Factor {name:'no id'}); " +
        "MATCH (p:RecoveryPath {id:'noid.p1'}), (f1:Factor {id:'f1'}) CREATE (p)-[:NEEDS]->(f1);",
    );
    try {
      const result = await runScenario(q, {});
      expect(result.locked).toContain('noid');
      const e = result.explanations.find((x) => x.account === 'noid')!;
      expect(e.paths[0]!.missing).toEqual([{ type: 'Factor', id: 'null' }]);
    } finally {
      rows(db, "MATCH (n) WHERE n.id IN ['noid', 'noid.p1'] OR n.name = 'no id' DETACH DELETE n");
    }
  });

  it('rejects scenario ids that do not exist instead of ignoring them', async () => {
    await expect(runScenario(q, { factors: ['nope'] })).rejects.toThrow(/nope/);
    await expect(runScenario(q, { takeover: ['ghost'] })).rejects.toThrow(/ghost/);
  });
});

describe('preset fixture', () => {
  let q: Query;
  beforeAll(async () => {
    const db = await openMemoryDb();
    load(db, fixture('presets.cypher'));
    q = toQuery(db);
  });

  it('every account is recoverable with no loss', async () => {
    const result = await runScenario(q, {});
    expect(result.locked).toEqual([]);
    expect(result.recovered.map((r) => r.id).sort()).toEqual([...PRESET_ACCOUNTS].sort());
  });

  it.each(Object.keys(PRESET_LOCKED))('preset %s gives the expected loss', async (id) => {
    const preset = PRESETS.find((p) => p.id === id)!;
    expect(preset).toBeDefined();
    const result = await runScenario(q, preset.scenario);
    expect(result.lostFactors).toEqual(PRESET_LOST_FACTORS[id]);
    expect(result.locked).toEqual(PRESET_LOCKED[id]);
  });

  it('the three presets give three different lockout sets (AC3)', () => {
    expect(new Set(Object.values(PRESET_LOCKED).map((x) => x.join())).size).toBe(3);
  });

  it('email takeover names the reach', async () => {
    const preset = PRESETS.find((p) => p.id === 'email_takeover')!;
    const result = await runScenario(q, preset.scenario);
    expect(result.takenOver).toEqual(['email']);
    expect(result.takeoverReach).toEqual(PRESET_TAKEOVER_REACH);
  });
});

describe('random graphs against the oracle', () => {
  let db: RelateDb;
  beforeAll(async () => {
    db = await openMemoryDb();
  });

  const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);

  it.each(SEEDS)('seed %i: fixpoint, takeover and SPOF agree with the oracle', async (seed) => {
    rows(db, 'MATCH (n) DETACH DELETE n');
    const graph = randomGraph(seed);
    load(db, toCypher(graph));
    const q = toQuery(db);
    const lostFactors = graph.factors.filter((_, i) => (seed >> i) & 1);
    const excluded = seed % 3 === 0 ? [graph.accounts[seed % graph.accounts.length]!] : [];

    const result = await runScenario(q, { factors: lostFactors, accounts: excluded });
    const expected = oracleRounds(graph, { lostFactors, excluded });
    expect(roundsOf(result.recovered)).toEqual(Object.fromEntries(expected));
    expect([...oracleTarski(graph, { lostFactors, excluded })].sort()).toEqual([...expected.keys()].sort());
    expect(result.rounds).toBeLessThanOrEqual(graph.accounts.length);

    const seedAccount = graph.accounts[seed % graph.accounts.length]!;
    const takeover = await runScenario(q, { takeover: [seedAccount] });
    const reach = oracleRounds(graph, { seeds: [seedAccount], factors: [] });
    expect(takeover.takeoverReach).toEqual([...reach.keys()].filter((a) => a !== seedAccount).sort());

    if (excluded.length === 0) {
      const got = (await rankSpof(q, result)).map((s) => [ref(s), s.impact] as [string, number]);
      expect(got).toEqual(bruteSpof(graph, lostFactors));
    }
  });
});

describe('cycles (pure)', () => {
  it('finds a self loop, a pair and ignores a chain', () => {
    const blocked = (account: string, needs: string[]) => ({
      account,
      status: 'blocked' as const,
      paths: [{ id: `${account}.p`, needs: needs.length, empty: false, missing: needs.map((id) => ({ type: 'Account' as const, id })) }],
    });
    const cycles = findCycles([blocked('a', ['b']), blocked('b', ['a']), blocked('c', ['a']), blocked('s', ['s'])]);
    expect(cycles).toEqual([['a', 'b'], ['s']]);
  });
});
