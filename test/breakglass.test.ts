/** FR8 / AC7 (logic) against REAL Relate WASM: order from the rounds, no secrets. */
import type { RelateDb } from '@relate/relate-wasm';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { breakGlass, type BreakGlassSheet } from '../src/core/breakglass';
import type { Query } from '../src/core/model';
import { PRESETS, runScenario, type Scenario } from '../src/core/scenarios';
import { SHEET_NO_LOSS, SHEET_PHONE_LOST } from './fixtures/advisor-expected';
import { load, openMemoryDb, rows, toQuery } from './helpers/relate';

const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

async function loaded(path: string): Promise<{ db: RelateDb; q: Query }> {
  const db = await openMemoryDb();
  load(db, file(path));
  return { db, q: toQuery(db) };
}

async function sheetFor(q: Query, scenario: Scenario) {
  const result = await runScenario(q, scenario);
  return { result, sheet: await breakGlass(q, result) };
}

const lines = (sheet: BreakGlassSheet) => sheet.steps.map((s) => s.line);

describe('break-glass: hand-worked fixture', () => {
  let q: Query;
  beforeAll(async () => {
    ({ q } = await loaded('./fixtures/advisor.cypher'));
  });

  it('lists the recovery order with no loss', async () => {
    const { sheet } = await sheetFor(q, {});
    expect(lines(sheet)).toEqual(SHEET_NO_LOSS);
    expect(sheet.notRecoverable).toEqual([{ account: 'Orphan', reason: 'no_paths' }]);
  });

  it('uses the path that is still open when the phone location is lost', async () => {
    const { sheet } = await sheetFor(q, { locations: ['phone'] });
    expect(lines(sheet)).toEqual(SHEET_PHONE_LOST);
    expect(sheet.steps[0]!.methods).toEqual([
      { type: 'factor', name: 'Printed codes', kind: 'backup_codes', location: 'home' },
    ]);
    expect(sheet.steps[2]!.methods).toEqual([{ type: 'account', name: 'Mail', step: 1 }]);
    expect(sheet.notRecoverable.map((n) => n.account)).toEqual(['Bank', 'Card', 'Orphan', 'Tax']);
  });

  it('says why an account is not on the sheet', async () => {
    const { sheet } = await sheetFor(q, { takeover: ['mail'], accounts: ['wall'] });
    expect(Object.fromEntries(sheet.notRecoverable.map((n) => [n.account, n.reason]))).toEqual({
      Mail: 'taken_over',
      'Alt mail': 'taken_over',
      Shop: 'taken_over',
      Wallet: 'lost',
      Tax: 'blocked',
      Orphan: 'no_paths',
    });
  });

  it('refuses a scenario result that no longer fits the graph', async () => {
    const result = await runScenario(q, {});
    await expect(breakGlass(q, { ...result, heldFactors: [] })).rejects.toThrow(/run the scenario again/);
  });

  it('is empty for an empty graph', async () => {
    const empty = toQuery(await openMemoryDb());
    const { sheet } = await sheetFor(empty, {});
    expect(sheet).toEqual({ steps: [], notRecoverable: [] });
  });

  it('picks the open path when two paths share an id', async () => {
    const { q: own } = await loaded('./fixtures/advisor.cypher');
    // A second path also called wall.p1, which needs an account that never opens.
    await own(`MATCH (w:Account {id:'wall'}), (o:Account {id:'orphan'})
      CREATE (w)-[:HAS_PATH]->(:RecoveryPath {id:'wall.p1'})-[:NEEDS]->(o)`);
    const { sheet } = await sheetFor(own, {});
    expect(sheet.steps.find((s) => s.account === 'Wallet')!.line).toBe('3. Wallet via Memorised password (memory)');
  });
});

describe('break-glass: demo persona', () => {
  let q: Query;
  beforeAll(async () => {
    ({ q } = await loaded('../seed/persona.cypher'));
  });

  it.each([{ id: 'no_loss', scenario: {} }, ...PRESETS])('$id: the steps follow the rounds', async ({ scenario }) => {
    const { result, sheet } = await sheetFor(q, scenario);
    const names = new Map(
      (await q('MATCH (a:Account) RETURN a.id AS id, a.name AS name')).map((r) => [String(r.id), String(r.name)]),
    );

    // Same accounts, same rounds, same order as FR2.
    expect(sheet.steps.map((s) => [s.account, s.round])).toEqual(result.recovered.map((r) => [names.get(r.id), r.round]));
    expect(sheet.notRecoverable.map((n) => n.account)).toEqual(result.locked.map((id) => names.get(id)));
    sheet.steps.forEach((step, i) => {
      expect(step.step).toBe(i + 1);
      expect(step.line.startsWith(`${i + 1}. ${step.account} via `)).toBe(true);
      expect(step.methods.length).toBeGreaterThan(0);
      if (i > 0) expect(step.round).toBeGreaterThanOrEqual(sheet.steps[i - 1]!.round);
      // An account used as a method was recovered in an earlier round.
      for (const m of step.methods.filter((x) => x.type === 'account')) {
        const earlier = sheet.steps[m.step! - 1]!;
        expect(earlier.account).toBe(m.name);
        expect(earlier.round).toBeLessThan(step.round);
      }
    });
  });

  it('never names a lost factor', async () => {
    const { sheet } = await sheetFor(q, PRESETS[0]!.scenario);
    const used = sheet.steps.flatMap((s) => s.methods).filter((m) => m.type === 'factor');
    expect(used.map((m) => m.location).filter((l) => l === 'phone' || l === 'home')).toEqual([]);
    expect(used.map((m) => m.name)).not.toContain('Phone');
  });
});

describe('break-glass: no secrets', () => {
  it('reads and prints names, methods and locations only', async () => {
    const { db, q } = await loaded('./fixtures/advisor.cypher');
    // Secrets on every kind of node and on a relationship, marked and unmarked.
    rows(db, `MATCH (f:Factor) SET f.secret = 'SENTINEL-secret', f.value = 'SENTINEL-value',
      f.code = 'SENTINEL-code', f.password = 'SENTINEL-password', f.notes = 'SENTINEL-notes'`);
    rows(db, `MATCH (a:Account) SET a.secret = true, a.password = 'SENTINEL-account', a.recoveryKey = 'SENTINEL-key'`);
    rows(db, `MATCH (p:RecoveryPath) SET p.secret = 'SENTINEL-path', p.answer = 'SENTINEL-answer'`);
    rows(db, `MATCH ()-[r:NEEDS]->() SET r.secret = 'SENTINEL-edge'`);
    expect(JSON.stringify(rows(db, 'MATCH (n) RETURN properties(n) AS p'))).toContain('SENTINEL-code');

    const sent: string[] = [];
    const watched: Query = (cypher, params) => {
      sent.push(cypher);
      return q(cypher, params);
    };
    const keys = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
          keys.add(key);
          walk(inner);
        }
      }
    };

    for (const scenario of [{}, { locations: ['phone'] }, { takeover: ['mail'] }]) {
      const result = await runScenario(q, scenario);
      const sheet = await breakGlass(watched, result);
      expect(JSON.stringify(sheet)).not.toContain('SENTINEL');
      walk(sheet);
    }
    expect([...keys].sort()).toEqual(
      ['account', 'kind', 'line', 'location', 'methods', 'name', 'notRecoverable', 'reason', 'round', 'step', 'steps', 'type'],
    );

    // The queries themselves read no other property, and never a whole node.
    const read = new Set(sent.flatMap((c) => [...c.matchAll(/\b[anp]\.(\w+)/g)].map((m) => m[1])));
    expect([...read].sort()).toEqual(['id', 'kind', 'location', 'name']);
    for (const cypher of sent) {
      expect(cypher).not.toMatch(/properties\s*\(|RETURN\s+[anpr]\s*(,|$)/i);
    }
  });
});
