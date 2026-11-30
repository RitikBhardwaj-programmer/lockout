/** The scratch databases of the worker protocol, on REAL Relate WASM: they never touch the saved graph. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { advise, type ScratchDb } from '../src/core/advisor';
import type { Query } from '../src/core/model';
import { PRESETS } from '../src/core/scenarios';
import type { EngineCall, EngineClient } from '../src/engine/client';
import { createHost } from '../src/engine/host';
import { PERSONA_PRESETS } from './fixtures/persona-expected';
import { hostEngine } from './helpers/host-worker';
import { load, openMemoryDb, rows } from './helpers/relate';

const persona = readFileSync(new URL('../seed/persona.cypher', import.meta.url), 'utf8');
const COUNT = 'MATCH (n) RETURN count(n) AS n';

const savedQuery = (engine: EngineClient): Query => async (cypher, params) =>
  (await engine.execute(cypher, params)).rows;

async function openScratch(engine: EngineClient): Promise<ScratchDb> {
  const session = await engine.openScratch();
  return { query: async (cypher, params) => (await session.execute(cypher, params)).rows, close: session.close };
}

describe('scratch databases', () => {
  it('starts empty and keeps its writes away from the saved graph', async () => {
    const { engine, saved } = await hostEngine();
    await engine.execute('CREATE (:Kept)');
    const scratch = await engine.openScratch();

    expect((await scratch.execute(COUNT)).rows).toEqual([{ n: 0 }]);
    await scratch.execute('CREATE (:A), (:B)');
    await scratch.executeScript('CREATE (:C); MATCH (n:Kept) DETACH DELETE n;');
    await scratch.execute('MATCH (n) DETACH DELETE n');

    expect(rows(saved, 'MATCH (n) RETURN labels(n) AS l')).toEqual([{ l: ['Kept'] }]);
  });

  it('keeps two scratch databases apart', async () => {
    const { engine } = await hostEngine();
    const [first, second] = [await engine.openScratch(), await engine.openScratch()];
    await first.execute('CREATE (:A)');
    expect((await second.execute(COUNT)).rows).toEqual([{ n: 0 }]);
    expect((await first.execute(COUNT)).rows).toEqual([{ n: 1 }]);
  });

  it('frees the database on close and rejects later calls without touching the saved graph', async () => {
    const { engine, saved, scratches } = await hostEngine();
    const scratch = await engine.openScratch();
    await scratch.close();
    expect(scratches.map((s) => s.freed)).toEqual([true]);

    await expect(scratch.execute('CREATE (:Leak)')).rejects.toMatchObject({
      code: 'engine',
      message: expect.stringContaining('unknown scratch database'),
    });
    await expect(scratch.executeScript('CREATE (:Leak);')).rejects.toMatchObject({ code: 'engine' });
    expect(rows(saved, COUNT)).toEqual([{ n: 0 }]);
  });

  it('rejects a scratch call after the worker was restarted, even if a new worker runs', async () => {
    const { engine, saved, workers } = await hostEngine();
    const old = await engine.openScratch();
    engine.restart();
    await engine.execute('RETURN 1'); // starts the second worker
    const fresh = await engine.openScratch();

    await expect(old.execute('CREATE (:Leak)')).rejects.toMatchObject({
      code: 'crash',
      message: expect.stringContaining('scratch database was lost'),
    });
    await old.close(); // nothing left to free
    expect((await fresh.execute(COUNT)).rows).toEqual([{ n: 0 }]);
    expect(rows(saved, COUNT)).toEqual([{ n: 0 }]);
    expect(workers()).toBe(2);
  });

  it('does not start a worker for a scratch call after a restart', async () => {
    const { engine, workers } = await hostEngine();
    const scratch = await engine.openScratch();
    engine.restart();
    await expect(scratch.execute('RETURN 1')).rejects.toMatchObject({ code: 'crash' });
    await scratch.close();
    expect(workers()).toBe(1);
  });

  it('reports a rejected statement as a query error and keeps the database', async () => {
    const { engine } = await hostEngine();
    const scratch = await engine.openScratch();
    await scratch.execute('CREATE (:A)');
    await expect(scratch.execute('MATC')).rejects.toMatchObject({ code: 'query' });
    expect((await scratch.execute(COUNT)).rows).toEqual([{ n: 1 }]);
  });

  it('runs the advisor on the persona through the protocol and leaves the saved graph unchanged', async () => {
    const { engine, saved, scratches } = await hostEngine();
    load(saved, persona);
    const snapshot = () => JSON.stringify(rows(saved, 'MATCH (n) OPTIONAL MATCH (n)-[r]->(m) RETURN elementId(n) AS a, labels(n) AS l, properties(n) AS p, type(r) AS t, elementId(m) AS b'));
    const before = snapshot();
    const { scenario } = PRESETS[0]!;

    const advice = await advise(savedQuery(engine), () => openScratch(engine), scenario);

    const expected = PERSONA_PRESETS[PRESETS[0]!.id]!;
    expect(advice.fixes.map((f) => [f.target, f.after, f.regained])).toEqual(expected.fixes);
    expect(snapshot()).toBe(before);
    expect(scratches.map((s) => s.freed)).toEqual([true]);
  });
});

describe('createHost', () => {
  it('rejects a scratch statement for a handle that was never opened', async () => {
    const saved = await openMemoryDb();
    const handle = createHost({
      openSaved: async () => saved,
      openScratch: () => {
        throw new Error('not used');
      },
    });
    for (const request of [
      { id: 1, kind: 'scratch_execute', handle: 7, query: 'CREATE (:Leak)' },
      { id: 2, kind: 'scratch_script', handle: 7, script: 'CREATE (:Leak);' },
      { id: 3, kind: 'scratch_close', handle: 7 },
    ] as const) {
      await expect(handle(request)).resolves.toMatchObject({ id: request.id, ok: false, code: 'engine' });
    }
    expect(rows(saved, COUNT)).toEqual([{ n: 0 }]);
  });

  it('reports a locked store, then tries to open it again', async () => {
    const saved = await openMemoryDb();
    let attempts = 0;
    const handle = createHost({
      openSaved: async () => {
        if (++attempts === 1) throw new Error('storage locked: opfs://lockout');
        return saved;
      },
      openScratch: () => saved,
    });
    await expect(handle({ id: 1, kind: 'open' })).resolves.toMatchObject({ ok: false, code: 'locked' });
    await expect(handle({ id: 2, kind: 'open' })).resolves.toMatchObject({ ok: true });
  });

  it('reports any other open failure', async () => {
    const handle = createHost({
      openSaved: async () => {
        throw new Error('bad wasm');
      },
      openScratch: () => {
        throw new Error('not used');
      },
    });
    await expect(handle({ id: 1, kind: 'open' })).resolves.toMatchObject({ ok: false, code: 'open' });
  });
});

describe('call log', () => {
  it('reports every statement with its target, envelopes or error', async () => {
    const calls: EngineCall[] = [];
    const { engine } = await hostEngine({ onCall: (call) => calls.push(call) });
    await engine.execute('RETURN $x AS x', { x: 1 });
    await engine.executeScript('CREATE (:A); CREATE (:B);');
    const scratch = await engine.openScratch();
    await scratch.execute('RETURN 2 AS two');
    await engine.execute('MATC').catch(() => undefined);
    await scratch.close();

    expect(calls.map((c) => [c.target, c.kind, c.text])).toEqual([
      ['saved', 'execute', 'RETURN $x AS x'],
      ['saved', 'script', 'CREATE (:A); CREATE (:B);'],
      ['scratch', 'execute', 'RETURN 2 AS two'],
      ['saved', 'execute', 'MATC'],
    ]);
    expect(calls[0]!.params).toEqual({ x: 1 });
    expect(calls[0]!.envelopes![0]!.elapsed_ms).toEqual(expect.any(Number));
    expect(calls[1]!.envelopes).toHaveLength(2);
    expect(calls[3]!.envelopes).toBeUndefined();
    expect(calls[3]!.error).toMatchObject({ code: 'query' });
  });
});
