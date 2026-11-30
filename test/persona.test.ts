/** The demo persona (seed/persona.cypher): AC2, AC3 and the cycle the video needs. */
import type { RelateDb } from '@relate/relate-wasm';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { FACTOR_KINDS, type Query } from '../src/core/model';
import { PRESETS, runScenario } from '../src/core/scenarios';
import { PERSONA_ACCOUNT_COUNT, PERSONA_PRESETS } from './fixtures/persona-expected';
import { dumpGraph, oracleRounds, type Graph } from './helpers/oracle';
import { load, openMemoryDb, rows, toQuery } from './helpers/relate';

describe('demo persona', () => {
  let db: RelateDb;
  let q: Query;
  let graph: Graph;

  beforeAll(async () => {
    db = await openMemoryDb();
    load(db, readFileSync(new URL('../seed/persona.cypher', import.meta.url), 'utf8'));
    q = toQuery(db);
    graph = dumpGraph(db);
  });

  it('is a well-formed graph of 24 or more accounts', () => {
    expect(graph.accounts.length).toBe(PERSONA_ACCOUNT_COUNT);
    expect(graph.accounts.length).toBeGreaterThanOrEqual(24);
    expect(new Set(graph.accounts).size).toBe(graph.accounts.length);
    expect(new Set(graph.factors).size).toBe(graph.factors.length);

    // Every need points at a node that exists, with the right label.
    const known = new Set([...graph.accounts.map((a) => `Account:${a}`), ...graph.factors.map((f) => `Factor:${f}`)]);
    for (const path of graph.paths) {
      expect(path.needs.length, path.id).toBeGreaterThan(0);
      for (const need of path.needs) expect(known.has(need), `${path.id} ${need}`).toBe(true);
    }
    // A statement that matched nothing would silently create no path.
    expect(new Set(graph.paths.map((p) => p.account)).size).toBe(graph.accounts.length);
    expect(new Set(graph.paths.map((p) => p.id)).size).toBe(graph.paths.length);
    expect(rows(db, 'MATCH ()-[r:NEEDS]->() RETURN count(r) AS n')[0]!.n).toBe(
      graph.paths.reduce((sum, p) => sum + p.needs.length, 0),
    );
  });

  it('uses the schema of docs/semantics.md and holds no other property', () => {
    for (const f of rows(db, 'MATCH (f:Factor) RETURN f.kind AS kind, f.location AS location, f.role AS role, f.name AS name')) {
      expect(FACTOR_KINDS).toContain(f.kind);
      expect(typeof f.location).toBe('string');
      expect(typeof f.name).toBe('string');
      if (f.role !== null) expect(['phone', 'laptop']).toContain(f.role);
    }
    expect(rows(db, "MATCH (a:Account {role:'primary_email'}) RETURN a.id AS id")).toEqual([{ id: 'mail' }]);
    const keys = new Set(rows(db, 'MATCH (n) UNWIND keys(n) AS k RETURN DISTINCT k').map((r) => r.k));
    expect([...keys].sort()).toEqual(['id', 'kind', 'location', 'name', 'role']);
  });

  it('every account is recoverable with no loss (AC2)', async () => {
    expect(oracleRounds(graph).size).toBe(PERSONA_ACCOUNT_COUNT);
    const result = await runScenario(q, {});
    expect(result.locked).toEqual([]);
    expect(result.recovered.length).toBe(PERSONA_ACCOUNT_COUNT);
  });

  it.each(PRESETS.map((p) => p.id))('preset %s: hand expectation, oracle and core agree', async (id) => {
    const expected = PERSONA_PRESETS[id]!;
    const result = await runScenario(q, PRESETS.find((p) => p.id === id)!.scenario);

    expect(result.lostFactors).toEqual(expected.lostFactors);
    expect(result.takeoverReach).toEqual(expected.takeoverReach);
    expect(result.locked).toEqual(expected.locked);
    expect(result.cycles).toEqual(expected.cycles);

    // The oracle works out the reach and the user's side on its own.
    const taken = id === 'email_takeover' ? ['mail'] : [];
    const reach = taken.length > 0 ? [...oracleRounds(graph, { seeds: taken, factors: [] }).keys()] : [];
    const user = oracleRounds(graph, { lostFactors: expected.lostFactors, excluded: reach });
    expect(graph.accounts.filter((a) => !user.has(a))).toEqual(expected.locked);
    expect(Object.fromEntries(result.recovered.map((r) => [r.id, r.round]))).toEqual(Object.fromEntries(user));
  });

  it('the presets lock three different sets, and one holds a lockout cycle', () => {
    const sets = PRESETS.map((p) => PERSONA_PRESETS[p.id]!.locked.join());
    expect(new Set(sets).size).toBe(3);
    expect(PERSONA_PRESETS.phone_stolen_abroad!.cycles.length).toBeGreaterThan(0);
  });
});
