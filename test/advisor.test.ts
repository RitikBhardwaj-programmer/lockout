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
import { advise, FIX_KINDS, fixDetail, type Fix, type ScratchDb } from '../src/core/advisor';
import type { Query } from '../src/core/model';
import { PRESETS, runScenario, type Scenario } from '../src/core/scenarios';
import { ADVISOR_CASES, ADVISOR_MAIL_ALTERNATIVES, PERSONA_TAKEOVER_ADVICE } from './fixtures/advisor-expected';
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

/** The locked accounts with the fix applied, by the oracle: no Cypher involved. */
function oracleAfter(
  graph: Graph,
  fix: Pick<Fix, 'kind' | 'target' | 'path'>,
  lostFactors: string[],
  takenOver: string[],
  lostAccounts: string[] = [],
): string[] {
  const added: Graph = {
    accounts: [...graph.accounts],
    factors: [...graph.factors],
    paths: [...graph.paths],
  };
  if (fix.kind === 'remove_path') {
    added.paths = added.paths.filter((p) => p.id !== fix.path);
  } else if (fix.kind === 'harden_path') {
    added.factors.push('oracle-factor');
    added.paths = added.paths.map((p) =>
      p.id === fix.path ? { ...p, needs: [...p.needs, 'Factor:oracle-factor'] } : p,
    );
  } else if (fix.kind === 'second_email') {
    added.factors.push('oracle-factor');
    added.accounts.push('oracle-email');
    added.paths.push(
      { id: 'oracle-path', account: fix.target, needs: ['Account:oracle-email'] },
      { id: 'oracle-email-path', account: 'oracle-email', needs: ['Factor:oracle-factor'] },
    );
  } else {
    added.factors.push('oracle-factor');
    added.paths.push({ id: 'oracle-path', account: fix.target, needs: ['Factor:oracle-factor'] });
  }
  const reach = takenOver.length > 0 ? [...oracleRounds(added, { factors: [], seeds: takenOver }).keys()] : [];
  const excluded = [...new Set([...lostAccounts, ...takenOver, ...reach])];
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

describe('advisor: takeover path fixes, guard and fixDetail', () => {
  it('rejects remove_path when removing the attacker path would lock an account with nothing lost', async () => {
    const { db, q } = await loaded(`
      CREATE (:Factor {id:'f1', name:'Password', kind:'password', location:'memory'}),
             (:Account {id:'mail', name:'Mail'}),
             (:Account {id:'only', name:'Only'}),
             (:Account {id:'other', name:'Other'});
      MATCH (m:Account {id:'mail'}), (o:Account {id:'only'}), (r:Account {id:'other'}), (f:Factor {id:'f1'})
      CREATE (m)-[:HAS_PATH]->(:RecoveryPath {id:'mail.p1'})-[:NEEDS]->(f),
             (o)-[:HAS_PATH]->(:RecoveryPath {id:'only.p1'})-[:NEEDS]->(m),
             (r)-[:HAS_PATH]->(:RecoveryPath {id:'other.p1'})-[:NEEDS]->(o),
             (r)-[:HAS_PATH]->(:RecoveryPath {id:'other.p2'})-[:NEEDS]->(f);
    `);
    const before = snapshot(db);
    const advice = await advise(q, openScratch, { takeover: ['mail'] });

    expect(advice.before).toBe(3);
    // Removing only.p1 would win back 'other', but locks 'only' under no loss; the guard must reject it.
    expect(advice.fixes).toHaveLength(1);
    expect(advice.fixes[0]).toMatchObject({
      kind: 'remove_path',
      target: 'other',
      path: 'other.p1',
      via: ['only'],
      after: 2,
      regained: ['other'],
      alternatives: [
        { kind: 'harden_path', target: 'only', path: 'only.p1', via: ['mail'] },
        { kind: 'harden_path', target: 'other', path: 'other.p1', via: ['only'] },
      ],
    });
    const allRefs = advice.fixes.flatMap((f) => [f, ...f.alternatives]);
    expect(allRefs.some((r) => r.kind === 'remove_path' && r.target === 'only')).toBe(false);
    expect(advice.unfixable).toEqual(['mail', 'only']);
    expect(snapshot(db)).toBe(before);
  });

  it('lists no fix when the only attacker path is the account’s sole path', async () => {
    const { q } = await loaded(`
      CREATE (:Factor {id:'f1', name:'Password', kind:'password', location:'memory'}),
             (:Account {id:'mail', name:'Mail'}),
             (:Account {id:'only', name:'Only'});
      MATCH (m:Account {id:'mail'}), (o:Account {id:'only'}), (f:Factor {id:'f1'})
      CREATE (m)-[:HAS_PATH]->(:RecoveryPath {id:'mail.p1'})-[:NEEDS]->(f),
             (o)-[:HAS_PATH]->(:RecoveryPath {id:'only.p1'})-[:NEEDS]->(m);
    `);
    const advice = await advise(q, openScratch, { takeover: ['mail'] });
    expect(advice.before).toBe(2);
    expect(advice.fixes).toEqual([]);
    expect(advice.unfixable).toEqual(['mail', 'only']);
  });

  it('finds takeover path fixes even when every locked account is excluded', async () => {
    const { q } = await loaded(`
      CREATE (:Factor {id:'f1', name:'Password', kind:'password', location:'memory'}),
             (:Account {id:'mail', name:'Mail'}),
             (:Account {id:'backup', name:'Backup'});
      MATCH (m:Account {id:'mail'}), (b:Account {id:'backup'}), (f:Factor {id:'f1'})
      CREATE (b)-[:HAS_PATH]->(:RecoveryPath {id:'backup.p1'})-[:NEEDS]->(f),
             (b)-[:HAS_PATH]->(:RecoveryPath {id:'backup.p2'})-[:NEEDS]->(m);
    `);
    const advice = await advise(q, openScratch, { takeover: ['mail'] });
    expect(advice.before).toBe(2);
    expect(advice.fixes[0]).toMatchObject({
      kind: 'remove_path',
      target: 'backup',
      path: 'backup.p2',
      via: ['mail'],
      after: 1,
      regained: ['backup'],
      alternatives: [{ kind: 'harden_path', target: 'backup', path: 'backup.p2', via: ['mail'] }],
    });
    expect(advice.unfixable).toEqual(['mail']);
  });

  it('formats fixDetail for remove_path, harden_path and additive fixes', () => {
    const names = (id: string) => ({ mail: 'Primary email', backup: 'Backup email', phone: 'Alt' }[id] ?? id);
    expect(fixDetail({ kind: 'remove_path', target: 'backup', path: 'p1', via: ['mail'] }, names)).toBe(
      'At Backup email: stop allowing recovery through Primary email.',
    );
    expect(fixDetail({ kind: 'harden_path', target: 'backup', path: 'p1', via: ['mail', 'phone'] }, names)).toBe(
      'At Backup email: turn on 2-step verification with a security key, so recovery through Primary email and Alt alone is not enough.',
    );
    expect(fixDetail({ kind: 'backup_codes', target: 'backup' }, names)).toBe('Add it to Backup email.');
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

  it.each(PRESETS.filter((p) => p.id !== 'email_takeover').map((p) => p.id))(
    'preset %s: up to 3 fixes, each count confirmed by the oracle',
    async (id) => {
      const { scenario } = PRESETS.find((p) => p.id === id)!;
      const expected = PERSONA_PRESETS[id]!;
      const before = snapshot(db);
      const base = await runScenario(q, scenario);
      const advice = await advise(q, openScratch, scenario);

      expect(advice.fixes.map((f) => [f.target, f.after, f.regained])).toEqual(expected.fixes);
      expect(advice.unfixable).toEqual(base.excluded);
      for (const fix of advice.fixes) {
        expect(fix.kind).toBe('backup_codes');
        expect(fix.path).toBeUndefined();
        expect(fix.via).toBeUndefined();
        // Every listed kind and target, not only the first.
        for (const ref of [fix, ...fix.alternatives]) {
          const locked = oracleAfter(graph, ref, base.lostFactors, base.takenOver, base.lostAccounts);
          expect(base.locked.filter((a) => !locked.includes(a))).toEqual(fix.regained);
          expect(locked.length).toBe(fix.after);
        }
      }
      expect(snapshot(db)).toBe(before);
    },
  );

  it('preset email_takeover: closes attacker paths, wins back >= 3 accounts, and updates unfixable', async () => {
    const { scenario } = PRESETS.find((p) => p.id === 'email_takeover')!;
    const before = snapshot(db);
    const base = await runScenario(q, scenario);
    const advice = await advise(q, openScratch, scenario);

    expect(advice.before).toBe(PERSONA_TAKEOVER_ADVICE.before);
    expect(advice.scored).toBe(PERSONA_TAKEOVER_ADVICE.scored);
    expect(advice.unfixable).toEqual(PERSONA_TAKEOVER_ADVICE.unfixable);
    expect(advice.fixes[0]!.regained.length).toBeGreaterThanOrEqual(3);
    expect(advice.fixes.map((f) => [f.target, f.after, f.regained])).toEqual(PERSONA_PRESETS.email_takeover!.fixes);
    expect(
      advice.fixes.map(({ kind, target, path, via, after, regained, alternatives }) => ({
        kind,
        target,
        path,
        via,
        after,
        regained,
        alternatives,
      })),
    ).toEqual(PERSONA_TAKEOVER_ADVICE.fixes);

    for (const fix of advice.fixes) {
      for (const ref of [fix, ...fix.alternatives]) {
        const locked = oracleAfter(graph, ref, base.lostFactors, base.takenOver, base.lostAccounts);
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
  const ADD_KINDS = FIX_KINDS.filter((k) => k !== 'remove_path' && k !== 'harden_path');

  it.each(SEEDS)('seed %i', async (seed) => {
    rows(db, 'MATCH (n) DETACH DELETE n');
    const graph = randomGraph(seed);
    load(db, toCypher(graph));
    const q = toQuery(db);
    const lostFactors = graph.factors.filter((_, i) => (seed >> i) & 1);
    const takenOver = seed % 3 === 0 ? [graph.accounts[seed % graph.accounts.length]!] : [];
    const scenario: Scenario = takenOver.length > 0 ? { factors: lostFactors, takeover: takenOver } : { factors: lostFactors };
    const base = await runScenario(q, scenario);
    const advice = await advise(q, openScratch, scenario);

    const noLossOpen = oracleRounds(graph, {});
    const noLossLocked = new Set(graph.accounts.filter((a) => !noLossOpen.has(a)));
    const regainedByAny = new Set<string>();
    const gains: number[] = [];

    // Brute force over every additive kind on every account, excluded and recoverable ones too.
    for (const target of graph.accounts) {
      for (const kind of ADD_KINDS) {
        const locked = oracleAfter(graph, { kind, target }, lostFactors, takenOver);
        const regained = base.locked.filter((a) => !locked.includes(a));
        for (const a of regained) regainedByAny.add(a);
        gains.push(regained.length);
      }
    }
    // Brute force over remove_path (guarded by no-loss) and harden_path on every path when takeoverReach > 0.
    if (base.takeoverReach.length > 0) {
      for (const p of graph.paths) {
        const removedNoLoss = oracleRounds({ ...graph, paths: graph.paths.filter((x) => x.id !== p.id) }, {});
        if (graph.accounts.every((a) => removedNoLoss.has(a) || noLossLocked.has(a))) {
          const locked = oracleAfter(graph, { kind: 'remove_path', target: p.account, path: p.id }, lostFactors, takenOver);
          const regained = base.locked.filter((a) => !locked.includes(a));
          for (const a of regained) regainedByAny.add(a);
          gains.push(regained.length);
        }
        const hardenedLocked = oracleAfter(
          graph,
          { kind: 'harden_path', target: p.account, path: p.id },
          lostFactors,
          takenOver,
        );
        const hardenedRegained = base.locked.filter((a) => !hardenedLocked.includes(a));
        for (const a of hardenedRegained) regainedByAny.add(a);
        gains.push(hardenedRegained.length);
      }
    }

    const best = Math.max(0, ...gains);
    expect(advice.fixes[0]?.regained.length ?? 0).toBe(best);
    expect(advice.fixes.length).toBeLessThanOrEqual(3);
    expect(advice.unfixable).toEqual(base.locked.filter((id) => base.excluded.includes(id) && !regainedByAny.has(id)));

    for (const fix of advice.fixes) {
      for (const ref of [fix, ...fix.alternatives]) {
        const locked = oracleAfter(graph, ref, lostFactors, takenOver);
        expect(fix.after).toBe(locked.length);
        expect(fix.regained).toEqual(base.locked.filter((a) => !locked.includes(a)));
      }
    }
    // No listed fix is covered by another one.
    for (const a of advice.fixes) {
      for (const b of advice.fixes) {
        if (a !== b) expect(a.regained.every((id) => b.regained.includes(id))).toBe(false);
      }
    }
  });
});
