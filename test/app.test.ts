/** The Stage 4 logic under the UI, on REAL Relate WASM: export/import (AC9), edits, views and layout. */
import type { RelateDb } from '@relate/relate-wasm';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyFix,
  deleteItem,
  describeFixChanges,
  EditError,
  hiddenNeeds,
  NAME_LIMIT,
  newId,
  pathsRemovedWith,
  saveAccount,
  saveAccountWithPath,
  saveFactor,
  savePath,
} from '../src/app/edit';
import { FIX_FACTOR } from '../src/core/advisor';
import { loadGraph, type Graph } from '../src/app/graph';
import { layoutGraph } from '../src/app/layout';
import { CallLog, elapsedMs } from '../src/app/log';
import { NO_LOSS, presetAvailable, scenarioTitle, toggle, toScenario } from '../src/app/scenario-state';
import { canWrite, hasPlanPrefix, splitStatements } from '../src/app/script';
import {
  countGraph,
  exportScript,
  ImportError,
  literal,
  prepareImport,
  replaceGraph,
} from '../src/app/transfer';
import { needKey, pathKey, scenarioView } from '../src/app/view';
import type { Query } from '../src/core/model';
import { PRESETS, runScenario } from '../src/core/scenarios';
import { PERSONA_PRESETS } from './fixtures/persona-expected';
import { hostEngine, type HostEngine } from './helpers/host-worker';
import { load, rows, toQuery } from './helpers/relate';

const persona = readFileSync(new URL('../seed/persona.cypher', import.meta.url), 'utf8');
const PERSONA_COUNTS = { accounts: 28, factors: 11 };
const [phone, fire, takeover] = PRESETS as [(typeof PRESETS)[0], (typeof PRESETS)[0], (typeof PRESETS)[0]];

/** Nodes and relationships by their properties, without internal ids. */
function content(db: RelateDb): string[] {
  return [
    ...rows(db, 'MATCH (n) RETURN labels(n) AS l, properties(n) AS p'),
    ...rows(
      db,
      'MATCH (a)-[r]->(b) RETURN a.id AS a, type(r) AS t, b.id AS b, labels(b) AS l, properties(r) AS p',
    ),
  ]
    .map((r) => JSON.stringify(r))
    .sort();
}

describe('export and import (FR11, AC9)', () => {
  let host: HostEngine;
  let q: Query;
  beforeEach(async () => {
    host = await hostEngine();
    load(host.saved, persona);
    q = toQuery(host.saved);
  });

  it('gives the same graph and counts after an export and an import', async () => {
    const before = content(host.saved);
    const counts = await countGraph(q);
    expect(counts).toMatchObject(PERSONA_COUNTS);

    const file = await exportScript(q, new Date('2026-12-01T10:00:00Z'));
    await host.engine.execute('MATCH (n) DETACH DELETE n');
    const prepared = await prepareImport(host.engine, file);
    await replaceGraph(host.engine, prepared);

    expect(prepared.counts).toEqual(counts);
    expect(await countGraph(q)).toEqual(counts);
    expect(content(host.saved)).toEqual(before);
    expect(await exportScript(q, new Date('2026-12-01T10:00:00Z'))).toBe(file);
  });

  it('resets an edited graph to the persona', async () => {
    const before = content(host.saved);
    await q("MATCH (a:Account {id: 'bank'}) SET a.name = 'Changed'");
    await q("CREATE (:Account {id: 'extra'})");
    await replaceGraph(host.engine, await prepareImport(host.engine, persona));
    expect(content(host.saved)).toEqual(before);
  });

  it('keeps quotes, newlines, backticks and emoji in text properties', async () => {
    await q('MATCH (n) DETACH DELETE n');
    const awkward = 'O\'Brien\\ "x"\n\t; // not a comment `y` é 😀';
    await q('CREATE (a:Account {id: $id, name: $name, role: $name})', { id: 'a;b', name: awkward });
    await q("MATCH (a:Account) CREATE (a)-[:HAS_PATH]->(p:RecoveryPath {id: $id})-[:NEEDS]->(:Factor {id: 'f', name: $name, kind: 'device', location: $name})", {
      id: awkward,
      name: awkward,
    });
    const before = content(host.saved);

    const file = await exportScript(q, new Date());
    await q('MATCH (n) DETACH DELETE n');
    await replaceGraph(host.engine, await prepareImport(host.engine, file));
    expect(content(host.saved)).toEqual(before);
  });

  it.each([
    ['a syntax error', 'MATC (n) RETURN n;', /statement 1/],
    ['an error after good statements', "CREATE (:Account {id: 'x'}); BOGUS;", /statement 2/],
    ['an empty file', '', /no accounts/],
    ['only comments', '// nothing here\n', /no accounts/],
    ['no accounts', "CREATE (:Factor {id: 'f'});", /no accounts/],
    ['an account without an id', "CREATE (:Account {name: 'x'});", /needs a text id/],
    ['two accounts with one id', "CREATE (:Account {id: 'x'}), (:Account {id: 'x'});", /two Account nodes/],
    ['two paths with one id', "CREATE (:Account {id: 'x'}), (:RecoveryPath {id: 'p'}), (:RecoveryPath {id: 'p'});", /two RecoveryPath/],
    ['a script that deletes everything', 'MATCH (n) DETACH DELETE n;', /no accounts/],
    ['a node with another label', "CREATE (:Account {id: 'a'}), (:Unrelated {id: 'payload', token: 'secret'});", /labelled Unrelated/],
    ['a node with two labels', "CREATE (:Account:Extra {id: 'a'});", /labelled Account:Extra/],
    ['an unknown property', "CREATE (:Account {id: 'a', password: 'hunter2'});", /property "password"/],
    ['a property that is not text', "CREATE (:Factor {id: 'f', name: 'x', kind: 'device', location: 1.5}), (:Account {id: 'a'});", /must be text/],
    ['a list property', "CREATE (:Account {id: 'a', name: ['x']});", /must be text/],
    ['a relationship the other way', "CREATE (a:Account {id: 'a'})<-[:HAS_PATH]-(:RecoveryPath {id: 'p'});", /HAS_PATH relationship/],
    ['another relationship type', "CREATE (:Account {id: 'a'})-[:KNOWS]->(:Account {id: 'b'});", /KNOWS relationship/],
    ['a relationship with properties', "CREATE (:Account {id: 'a'})-[:HAS_PATH {note: 'x'}]->(:RecoveryPath {id: 'p'});", /has properties/],
    ['a path without an account', "CREATE (:Account {id: 'a'}), (:RecoveryPath {id: 'p'});", /exactly one account/],
    ['a path of two accounts', "CREATE (a:Account {id: 'a'})-[:HAS_PATH]->(p:RecoveryPath {id: 'p'}), (:Account {id: 'b'})-[:HAS_PATH]->(p);", /exactly one account/],
    ['a path that needs one item twice', "CREATE (a:Account {id: 'a'})-[:HAS_PATH]->(p:RecoveryPath {id: 'p'}), (f:Factor {id: 'f', name: 'F', kind: 'device', location: 'home'}), (p)-[:NEEDS]->(f), (p)-[:NEEDS]->(f);", /needs the same item twice/],
    ['a factor kind the editor cannot show', "CREATE (:Account {id: 'a'}), (:Factor {id: 'f', name: 'F', kind: 'biometric', location: 'home'});", /kind "biometric"/],
    ['too many nodes', "UNWIND range(1, 5001) AS i CREATE (:Account {id: 'a' + toString(i)});", /limit is 5000/],
  ])('rejects %s and keeps the saved graph', async (_name, script, message) => {
    const before = content(host.saved);
    const attempt = prepareImport(host.engine, script);
    await expect(attempt).rejects.toBeInstanceOf(ImportError);
    await expect(attempt).rejects.toThrow(message);
    expect(content(host.saved)).toEqual(before);
    expect(host.scratches.every((s) => s.freed)).toBe(true);
  });

  it('leaves the saved graph as it was when the replace statement fails', async () => {
    const before = content(host.saved);
    await expect(
      replaceGraph(host.engine, { statement: 'CREATE (:A {v: 1 / 0})', counts: await countGraph(q) }),
    ).rejects.toMatchObject({ code: 'query' });
    expect(content(host.saved)).toEqual(before);
  });

  it('writes literals and refuses values Cypher cannot hold', () => {
    expect(literal(["a'b", 1, false, null])).toBe("['a\\'b', 1, false, null]");
    expect(() => literal({})).toThrow();
    expect(() => literal(Number.NaN)).toThrow();
  });
});

describe('editor (FR12)', () => {
  let host: HostEngine;
  let q: Query;
  let graph: Graph;
  const reload = async () => (graph = await loadGraph(q));
  beforeEach(async () => {
    host = await hostEngine();
    load(host.saved, persona);
    q = toQuery(host.saved);
    await reload();
  });

  it('adds an account, a factor and a path that then opens', async () => {
    const account = await saveAccount(q, graph, { name: '  Library   card ', primary: false });
    await reload();
    const factor = await saveFactor(q, graph, {
      name: 'Desk codes',
      kind: 'backup_codes',
      location: 'office',
      role: 'phone',
    });
    await reload();
    const path = await savePath(q, graph, {
      account,
      needs: [
        { type: 'Factor', id: factor },
        { type: 'Account', id: 'bank' },
      ],
    });
    await reload();

    expect(account).toBe('library_card');
    expect(graph.accounts.find((a) => a.id === account)).toEqual({ id: account, name: 'Library card' });
    // The role belongs to devices only.
    expect(graph.factors.find((f) => f.id === factor)).toEqual({
      id: factor,
      name: 'Desk codes',
      kind: 'backup_codes',
      location: 'office',
    });
    expect(graph.paths.find((p) => p.id === path)).toEqual({
      id: 'library_card.p1',
      account,
      needs: [
        { type: 'Factor', id: factor },
        { type: 'Account', id: 'bank' },
      ],
    });
    expect((await runScenario(q, {})).locked).toEqual([]);
    expect((await runScenario(q, { factors: [factor] })).locked).toEqual([account]);
  });

  it('gives a second item with the same name its own id', async () => {
    const id = await saveAccount(q, graph, { name: 'Bank', primary: false });
    expect(id).toBe('bank_2');
    expect(newId('Ünïcode Name!', [])).toBe('unicode_name');
    expect(newId('***', ['item'])).toBe('item_2');
  });

  it('renames without losing paths and moves the primary email to one account', async () => {
    const paths = graph.paths.length;
    await saveAccount(q, graph, { id: 'bank', name: 'My bank', primary: true });
    await reload();
    expect(graph.accounts.filter((a) => a.role === 'primary_email')).toEqual([
      { id: 'bank', name: 'My bank', role: 'primary_email' },
    ]);
    expect(graph.paths).toHaveLength(paths);
    await saveAccount(q, graph, { id: 'bank', name: 'My bank', primary: false });
    await reload();
    expect(graph.accounts.some((a) => a.role === 'primary_email')).toBe(false);
    expect(presetAvailable(takeover, graph)).toBe(false);
    expect(presetAvailable(phone, graph)).toBe(true);
  });

  it('changes a path in place, also to another account', async () => {
    await savePath(q, graph, { id: 'bank.p1', account: 'bank', needs: [{ type: 'Factor', id: 'parent' }] });
    await reload();
    expect(graph.paths.find((p) => p.id === 'bank.p1')).toMatchObject({
      account: 'bank',
      needs: [{ type: 'Factor', id: 'parent' }],
    });
    await savePath(q, graph, { id: 'bank.p1', account: 'tax', needs: [{ type: 'Factor', id: 'pw' }] });
    await reload();
    expect(graph.paths.filter((p) => p.id === 'bank.p1')).toEqual([
      { id: 'bank.p1', account: 'tax', needs: [{ type: 'Factor', id: 'pw' }] },
    ]);
    expect(await countGraph(q)).toMatchObject({ paths: graph.paths.length });
  });

  it.each([
    ['a need on its own account', "MATCH (a:Account {id:'bank'}) CREATE (a)-[:HAS_PATH]->(p:RecoveryPath {id:'bank.hidden'}), (p)-[:NEEDS]->(a)"],
    ['a need on another kind of node', "MATCH (a:Account {id:'bank'}) CREATE (a)-[:HAS_PATH]->(p:RecoveryPath {id:'bank.hidden'}), (p)-[:NEEDS]->(:Device {id:'yubikey'})"],
  ])('refuses to save a path with %s, because the form would drop it', async (_name, cypher) => {
    await q(cypher);
    await q("MATCH (p:RecoveryPath {id:'bank.hidden'}), (f:Factor {id:'pw'}) CREATE (p)-[:NEEDS]->(f)");
    await reload();
    const before = content(host.saved);
    const path = graph.paths.find((p) => p.id === 'bank.hidden')!;
    expect(hiddenNeeds(path)).toHaveLength(1);
    await expect(
      savePath(q, graph, { id: 'bank.hidden', account: 'bank', needs: [{ type: 'Factor', id: 'pw' }, { type: 'Factor', id: 'sim' }] }),
    ).rejects.toThrow(/cannot show/);
    expect(content(host.saved)).toEqual(before);
    // A normal path has no hidden needs.
    expect(hiddenNeeds(graph.paths.find((p) => p.id === 'bank.p1')!)).toEqual([]);
  });

  it.each([
    ['an empty name', () => saveAccount(q, graph, { name: '   ', primary: false })],
    ['a long name', () => saveAccount(q, graph, { name: 'x'.repeat(61), primary: false })],
    ['an unknown kind', () => saveFactor(q, graph, { name: 'x', kind: 'secret', location: 'home', role: '' })],
    ['no location', () => saveFactor(q, graph, { name: 'x', kind: 'device', location: '', role: '' })],
    ['a path with no needs', () => savePath(q, graph, { account: 'bank', needs: [] })],
    ['a path that needs itself', () => savePath(q, graph, { account: 'bank', needs: [{ type: 'Account', id: 'bank' }] })],
    ['a need that does not exist', () => savePath(q, graph, { account: 'bank', needs: [{ type: 'Factor', id: 'no' }] })],
    ['an account that is gone', () => saveAccount(q, graph, { id: 'gone', name: 'x', primary: false })],
  ])('refuses %s without writing', async (_name, attempt) => {
    const before = content(host.saved);
    await expect(attempt()).rejects.toBeInstanceOf(EditError);
    expect(content(host.saved)).toEqual(before);
  });

  it.each([
    ['account', 'bank'],
    ['factor', 'sim'],
  ] as const)('deletes a %s with every path that needs it', async (type, id) => {
    const expected = pathsRemovedWith(graph, type, id);
    const paths = graph.paths.length;
    await deleteItem(q, type, id);
    await reload();
    expect(paths - graph.paths.length).toBe(expected);
    expect(await countGraph(q)).toMatchObject({ paths: graph.paths.length });
    // No path is left with fewer needs than it had.
    expect(graph.paths.every((p) => !p.needs.some((n) => n.id === id))).toBe(true);
  });

  it('deletes one path', async () => {
    await deleteItem(q, 'path', 'bank.p1');
    await reload();
    expect(graph.paths.some((p) => p.id === 'bank.p1')).toBe(false);
    expect(graph.accounts).toHaveLength(28);
  });

  it('adds a new account with no first path when nothing is ticked, or with one path in one save', async () => {
    const initialPaths = graph.paths.length;
    const bare = await saveAccountWithPath(q, graph, { name: 'Library', primary: false }, []);
    await reload();
    expect(graph.accounts.some((a) => a.id === bare)).toBe(true);
    expect(graph.paths).toHaveLength(initialPaths);

    const withPath = await saveAccountWithPath(q, graph, { name: 'Brokerage', primary: false }, [
      { type: 'Factor', id: 'pw' },
      { type: 'Account', id: 'bank' },
    ]);
    await reload();
    expect(graph.accounts.find((a) => a.id === withPath)).toEqual({ id: withPath, name: 'Brokerage' });
    expect(graph.paths.filter((p) => p.account === withPath)).toEqual([
      {
        id: 'brokerage.p1',
        account: withPath,
        needs: [
          { type: 'Factor', id: 'pw' },
          { type: 'Account', id: 'bank' },
        ],
      },
    ]);
    expect((await runScenario(q, {})).locked).toEqual(['library']);
    expect((await runScenario(q, { factors: ['pw'] })).locked).toContain(withPath);
    expect((await runScenario(q, { accounts: ['bank'] })).locked).toContain(withPath);

    const beforeInvalid = content(host.saved);
    await expect(
      saveAccountWithPath(q, graph, { name: 'Orphan', primary: false }, [{ type: 'Factor', id: 'missing' }]),
    ).rejects.toBeInstanceOf(EditError);
    expect(content(host.saved)).toEqual(beforeInvalid);
  });

  it.each(['backup_codes', 'trusted_contact', 'hardware_key'] as const)(
    'applyFix (%s) adds a Planned factor and path on the target account',
    async (kind) => {
      const beforePaths = graph.paths.length;
      const beforeFactors = graph.factors.length;
      await applyFix(q, graph, { kind, target: 'bank' });
      await reload();

      expect(graph.accounts).toHaveLength(28);
      expect(graph.factors).toHaveLength(beforeFactors + 1);
      expect(graph.paths).toHaveLength(beforePaths + 1);

      const addedFactor = graph.factors.find((f) => f.name.startsWith('Planned: '))!;
      expect(addedFactor).toBeDefined();
      expect(addedFactor).toMatchObject(FIX_FACTOR[kind]);
      const addedPath = graph.paths.find((p) => p.account === 'bank' && p.id !== 'bank.p1')!;
      expect(addedPath).toEqual({
        id: 'bank.p2',
        account: 'bank',
        needs: [{ type: 'Factor', id: addedFactor.id }],
      });
      expect((await runScenario(q, phone.scenario)).locked.length).toBeLessThan(19);
    },
  );

  it('applyFix (second_email) adds a Planned account, factor and two paths, without id collisions on repeat', async () => {
    const beforeAccounts = graph.accounts.length;
    const beforeFactors = graph.factors.length;
    const beforePaths = graph.paths.length;

    await applyFix(q, graph, { kind: 'second_email', target: 'bank' });
    await reload();

    expect(graph.accounts).toHaveLength(beforeAccounts + 1);
    expect(graph.factors).toHaveLength(beforeFactors + 1);
    expect(graph.paths).toHaveLength(beforePaths + 2);

    const email = graph.accounts.find((a) => a.name === 'Planned: second email')!;
    const codes = graph.factors.find((f) => f.name === 'Planned: backup codes for the second email')!;
    expect(email).toBeDefined();
    expect(codes).toMatchObject({ kind: 'backup_codes', location: 'second_place' });
    expect(graph.paths.find((p) => p.account === email.id)).toEqual({
      id: `${email.id}.p1`,
      account: email.id,
      needs: [{ type: 'Factor', id: codes.id }],
    });
    expect(graph.paths.find((p) => p.account === 'bank' && p.id !== 'bank.p1')).toEqual({
      id: 'bank.p2',
      account: 'bank',
      needs: [{ type: 'Account', id: email.id }],
    });
    expect((await runScenario(q, phone.scenario)).locked).not.toContain('bank');

    // A second second_email fix on another target gets distinct ids.
    await applyFix(q, graph, { kind: 'second_email', target: 'gov_id' });
    await reload();
    expect(graph.accounts.filter((a) => a.name.startsWith('Planned: '))).toHaveLength(2);
    expect(graph.factors.filter((f) => f.name.startsWith('Planned: '))).toHaveLength(2);
    expect(graph.paths).toHaveLength(beforePaths + 4);
  });

  it('applyFix (harden_path) adds a Planned security key to the existing path while keeping old needs', async () => {
    const beforePaths = graph.paths.length;
    const beforeFactors = graph.factors.length;
    await applyFix(q, graph, { kind: 'harden_path', target: 'mail_backup', path: 'mail_backup.p2', via: ['mail'] });
    await reload();

    expect(graph.accounts).toHaveLength(28);
    expect(graph.factors).toHaveLength(beforeFactors + 1);
    expect(graph.paths).toHaveLength(beforePaths);

    const key = graph.factors.find((f) => f.name.startsWith('Planned: '))!;
    expect(key).toMatchObject({ kind: 'hardware_key', location: 'carried' });
    expect(graph.paths.find((p) => p.id === 'mail_backup.p2')).toEqual({
      id: 'mail_backup.p2',
      account: 'mail_backup',
      needs: [
        { type: 'Factor', id: key.id },
        { type: 'Account', id: 'mail' },
      ],
    });
    const after = await runScenario(q, takeover.scenario);
    expect(after.takeoverReach).not.toContain('mail_backup');
    expect(after.locked).toHaveLength(11);
  });

  it('applyFix (remove_path) deletes only that path and leaves all accounts and factors', async () => {
    const beforePaths = graph.paths.length;
    await applyFix(q, graph, { kind: 'remove_path', target: 'mail_backup', path: 'mail_backup.p2', via: ['mail'] });
    await reload();

    expect(graph.accounts).toHaveLength(28);
    expect(graph.factors).toHaveLength(11);
    expect(graph.paths).toHaveLength(beforePaths - 1);
    expect(graph.paths.some((p) => p.id === 'mail_backup.p2')).toBe(false);
    expect(graph.paths.some((p) => p.id === 'mail_backup.p1')).toBe(true);
    const after = await runScenario(q, takeover.scenario);
    expect(after.locked).toHaveLength(11);
  });

  it('keeps Planned names within NAME_LIMIT and supports export/import undo round-trip', async () => {
    const longId = await saveAccount(q, graph, { name: 'A'.repeat(55), primary: false });
    await reload();
    await applyFix(q, graph, { kind: 'backup_codes', target: longId });
    await reload();
    const planned = graph.factors.find((f) => f.name.startsWith('Planned: '))!;
    expect(planned.name.length).toBeLessThanOrEqual(NAME_LIMIT);

    const snapshot = await exportScript(q, new Date('2026-11-30'));
    const beforeUndo = content(host.saved);
    await applyFix(q, graph, { kind: 'remove_path', target: 'mail_backup', path: 'mail_backup.p2', via: ['mail'] });
    await reload();
    expect(content(host.saved)).not.toEqual(beforeUndo);

    await replaceGraph(host.engine, await prepareImport(host.engine, snapshot));
    expect(content(host.saved)).toEqual(beforeUndo);

    // The dialog names a path by its account and needs, never by its id.
    const removeText = describeFixChanges(graph, { kind: 'remove_path', target: 'mail_backup', path: 'mail_backup.p2', via: ['mail'] });
    expect(removeText).toBe(
      'Deletes the recovery path of Backup email that needs Primary email. No accounts or factors are deleted.',
    );
    const hardenText = describeFixChanges(graph, { kind: 'harden_path', target: 'mail_backup', path: 'mail_backup.p2', via: ['mail'] });
    expect(hardenText).toContain('Planned: security key for Backup email');
    expect(hardenText).toContain('as a new need on the recovery path of Backup email that needs Primary email.');
    expect(`${removeText} ${hardenText}`).not.toContain('mail_backup.p2');
  });

  it('applyFix refuses missing targets or paths and paths with hidden needs without writing', async () => {
    const before = content(host.saved);
    await expect(applyFix(q, graph, { kind: 'backup_codes', target: 'missing' })).rejects.toBeInstanceOf(EditError);
    await expect(applyFix(q, graph, { kind: 'remove_path', target: 'bank', path: 'missing.p1' })).rejects.toBeInstanceOf(
      EditError,
    );
    await expect(
      applyFix(q, graph, { kind: 'harden_path', target: 'bank', path: 'mail_backup.p2' }),
    ).rejects.toBeInstanceOf(EditError);

    await q(
      "MATCH (a:Account {id:'bank'}) CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'bank.hidden'})-[:NEEDS]->(:Device {id:'yubikey'})",
    );
    await reload();
    const beforeHidden = content(host.saved);
    await expect(
      applyFix(q, graph, { kind: 'harden_path', target: 'bank', path: 'bank.hidden' }),
    ).rejects.toBeInstanceOf(EditError);
    expect(content(host.saved)).toEqual(beforeHidden);
    expect(before).not.toEqual(beforeHidden);
  });
});

describe('scenario view, state and layout on the persona', () => {
  let q: Query;
  let graph: Graph;
  beforeEach(async () => {
    const host = await hostEngine();
    load(host.saved, persona);
    q = toQuery(host.saved);
    graph = await loadGraph(q);
  });

  const states = (view: ReturnType<typeof scenarioView>, state: string) =>
    [...view.accounts].filter(([, s]) => s === state).map(([id]) => id);

  it('marks locked accounts, lost factors and the cycle (AC4)', async () => {
    const result = await runScenario(q, phone.scenario);
    const view = scenarioView(graph, result);
    const expected = PERSONA_PRESETS[phone.id]!;
    expect(states(view, 'cycle')).toEqual(['mail', 'mail_backup']);
    expect([...states(view, 'locked'), ...states(view, 'cycle')].sort()).toEqual(expected.locked);
    expect([...view.lostFactors].sort()).toEqual(expected.lostFactors);
    const mailToBackup = graph.paths.find((p) => p.id === 'mail_backup.p2')!;
    expect(view.paths.get(pathKey(mailToBackup))).toBe('cycle');
    expect(view.needs.get(needKey(mailToBackup, 'Account', 'mail'))).toBe('cycle');
    const bank = graph.paths.find((p) => p.id === 'bank.p1')!;
    expect(view.paths.get(pathKey(bank))).toBe('blocked');
    expect(view.needs.get(needKey(bank, 'Factor', 'sim'))).toBe('missing');
    expect(view.needs.get(needKey(bank, 'Factor', 'pw'))).toBe('ok');
  });

  it('marks both cycles when the devices are lost', async () => {
    const view = scenarioView(graph, await runScenario(q, fire.scenario));
    expect(states(view, 'cycle')).toEqual(['cloud', 'mail', 'mail_backup', 'vault']);
  });

  it('separates the taken account from the takeover reach', async () => {
    const result = await runScenario(q, takeover.scenario);
    const view = scenarioView(graph, result);
    expect(states(view, 'taken')).toEqual(['mail']);
    expect(states(view, 'reach')).toEqual(PERSONA_PRESETS[takeover.id]!.takeoverReach);
    const backup = graph.paths.find((p) => p.id === 'mail_backup.p2')!;
    expect(view.paths.get(pathKey(backup))).toBe('attacker');
    // The user's own factors would open it, but the attacker is already there.
    expect(view.paths.get(pathKey(graph.paths.find((p) => p.id === 'mail.p1')!))).toBe('excluded');
  });

  it('shows a lost account in the attacker reach as reach, like the explanation', async () => {
    const reachable = PERSONA_PRESETS[takeover.id]!.takeoverReach[0]!;
    const result = await runScenario(q, { ...takeover.scenario, accounts: [reachable] });
    const view = scenarioView(graph, result);
    expect(view.accounts.get(reachable)).toBe('reach');
    expect(result.explanations.find((e) => e.account === reachable)?.status).toBe('taken_over');
  });

  it('shows the recovery path of every account when nothing is lost', async () => {
    const view = scenarioView(graph, await runScenario(q, {}));
    expect(states(view, 'ok')).toHaveLength(28);
    expect([...view.paths.values()].filter((s) => s === 'via')).toHaveLength(28);
  });

  it('turns a preset into explicit losses on the first toggle', async () => {
    const result = await runScenario(q, phone.scenario);
    const restored = toggle({ preset: phone.id }, result, 'factor', 'sim');
    expect(restored).toMatchObject({ preset: null, from: phone.label });
    expect(toScenario(restored, graph).factors).toEqual(result.lostFactors.filter((f) => f !== 'sim'));
    expect(scenarioTitle(restored)).toBe('Phone stolen abroad, changed by you');

    const next = await runScenario(q, toScenario(restored, graph));
    expect(next.locked.length).toBeLessThan(result.locked.length);
    const lost = toggle(restored, next, 'account', 'bank');
    expect(toScenario(lost, graph).accounts).toEqual(['bank']);
  });

  it('is back to no loss when the last loss is removed, and ignores deleted ids', async () => {
    const one = toggle(NO_LOSS, await runScenario(q, {}), 'factor', 'sim');
    expect(scenarioTitle(one)).toBe('Your own scenario');
    expect(toggle(one, await runScenario(q, toScenario(one, graph)), 'factor', 'sim')).toEqual(NO_LOSS);
    const stale = { preset: null, factors: ['gone', 'sim'], accounts: ['gone'], takeover: [] };
    expect(toScenario(stale, graph)).toEqual({ factors: ['sim'], accounts: [], takeover: [] });
  });

  it('lays out columns by recovery round, with every node in its own place', async () => {
    const result = await runScenario(q, {});
    const layout = layoutGraph(graph, new Map(result.recovered.map((r) => [r.id, r.round])));
    expect(layout.factors.size).toBe(11);
    expect(layout.accounts.size).toBe(28);
    expect(layout.paths.size).toBe(graph.paths.length);
    const spots = [...layout.factors.values(), ...layout.accounts.values()].map((p) => `${p.x},${p.y}`);
    expect(new Set(spots).size).toBe(39);
    const x = (id: string) => layout.accounts.get(id)!.x;
    expect(x('bank')).toBeLessThan(x('payments'));
    expect(x('cloud')).toBeLessThan(x('photos'));
    for (const f of layout.factors.values()) expect(f.x).toBeLessThan(x('bank'));
  });

  it('places accounts that never come back, and survives an empty graph', () => {
    const odd: Graph = { accounts: [{ id: 'a', name: 'a' }], factors: [], paths: [] };
    expect(layoutGraph(odd, new Map()).accounts.get('a')).toBeDefined();
    expect(layoutGraph({ accounts: [], factors: [], paths: [] }, new Map()).accounts.size).toBe(0);
  });
});

describe('inspect drawer data', () => {
  it('splits a script into the statements the engine runs', async () => {
    const host = await hostEngine();
    const envelopes = await host.engine.executeScript(persona);
    expect(splitStatements(persona)).toHaveLength(envelopes.length);
    expect(splitStatements("RETURN ';' AS a; // x;\n/* ; */ RETURN 2;\n// end")).toEqual([
      "RETURN ';' AS a",
      '// x;\n/* ; */ RETURN 2',
    ]);
  });

  it('offers PROFILE only for statements that cannot write', () => {
    expect(canWrite("MATCH (a) WHERE a.name = 'delete me' RETURN a // set")).toBe(false);
    for (const text of [
      'CREATE (:A)',
      'match (a) set a.x = 1',
      'MATCH (a) DETACH DELETE a',
      'MERGE (:A)',
      'MATCH (a) REMOVE a.x',
      'INSERT (:A)',
      'ALTER SOMETHING',
    ]) {
      expect(canWrite(text), text).toBe(true);
    }
    expect(hasPlanPrefix('// c\n profile MATCH (n) RETURN n')).toBe(true);
    expect(hasPlanPrefix('MATCH (n) RETURN n')).toBe(false);
  });

  it('keeps a bounded log and has no time for a failed call', () => {
    const log = new CallLog(2);
    const call = { target: 'saved', kind: 'execute', text: 'RETURN 1' } as const;
    log.add(call);
    log.add(call);
    const last = log.add({ ...call, error: { code: 'query', message: 'no' } });
    expect(log.list().map((e) => e.seq)).toEqual([2, 3]);
    expect(log.total).toBe(3);
    expect(elapsedMs(last)).toBeUndefined();
    const envelope = { columns: [], rows: [], stats: {}, error: null, elapsed_ms: 1.5 };
    expect(elapsedMs({ ...call, envelopes: [envelope, envelope] })).toBe(3);
  });
});
