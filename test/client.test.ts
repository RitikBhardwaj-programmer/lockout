import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EngineClient, type WorkerLike } from '../src/engine/client';
import type { Envelope, EngineRequest, EngineResponse } from '../src/engine/protocol';

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  readonly sent: EngineRequest[] = [];
  terminated = false;

  postMessage(request: EngineRequest): void {
    this.sent.push(request);
  }

  terminate(): void {
    this.terminated = true;
  }

  get last(): EngineRequest {
    return this.sent.at(-1)!;
  }

  reply(response: Omit<Extract<EngineResponse, { ok: true }>, 'id'> | Omit<Extract<EngineResponse, { ok: false }>, 'id'>) {
    this.onmessage?.({ data: { ...response, id: this.last.id } as EngineResponse });
  }

  succeed(value = 1): void {
    const envelope: Envelope = { columns: ['v'], rows: [{ v: value }], stats: {}, error: null };
    this.reply({ ok: true, envelopes: this.last.kind === 'open' ? [] : [envelope] });
  }
}

/** Lets the client's promise chain run. */
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('EngineClient', () => {
  let workers: FakeWorker[];
  let client: EngineClient;

  beforeEach(() => {
    vi.useFakeTimers();
    workers = [];
    client = new EngineClient(
      () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
      { timeoutMs: 100, openTimeoutMs: 1000 },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Starts a call and answers the open message of a new worker. */
  async function start(cypher = 'RETURN 1') {
    const result = client.execute(cypher);
    // Attach a handler now, so an expected rejection is not reported as unhandled.
    result.catch(() => undefined);
    await flush();
    const worker = workers.at(-1)!;
    if (worker.last.kind === 'open') {
      worker.succeed();
      await flush();
    }
    return { result, worker };
  }

  it('opens the engine before the first statement', async () => {
    const { result, worker } = await start();
    worker.succeed(7);
    await expect(result).resolves.toMatchObject({ rows: [{ v: 7 }] });
    expect(worker.sent.map((r) => r.kind)).toEqual(['open', 'execute']);
  });

  it('sends one request at a time', async () => {
    const { result: first, worker } = await start('first');
    const second = client.execute('second');
    await flush();
    expect(worker.sent).toHaveLength(2); // open + first

    worker.succeed(1);
    await first;
    await flush();
    expect(worker.last).toMatchObject({ kind: 'execute', query: 'second' });

    worker.succeed(2);
    await expect(second).resolves.toMatchObject({ rows: [{ v: 2 }] });
    expect(workers).toHaveLength(1);
  });

  it('ignores a response with another request id', async () => {
    const { result, worker } = await start();
    worker.onmessage?.({ data: { id: 999, ok: false, code: 'trap', message: 'stale' } });
    worker.succeed(3);
    await expect(result).resolves.toMatchObject({ rows: [{ v: 3 }] });
  });

  it('terminates the worker on timeout and starts a new one for the next call', async () => {
    const { result, worker } = await start();
    await vi.advanceTimersByTimeAsync(100);
    await expect(result).rejects.toMatchObject({ name: 'EngineError', code: 'timeout' });
    expect(worker.terminated).toBe(true);

    const next = await start();
    next.worker.succeed(4);
    await expect(next.result).resolves.toMatchObject({ rows: [{ v: 4 }] });
    expect(workers).toHaveLength(2);
    expect(next.worker.sent[0]!.kind).toBe('open');
  });

  it('allows a longer limit for one call', async () => {
    const result = client.execute('slow', undefined, 500);
    await flush();
    workers[0]!.succeed();
    await flush();
    await vi.advanceTimersByTimeAsync(400);
    workers[0]!.succeed(5);
    await expect(result).resolves.toMatchObject({ rows: [{ v: 5 }] });
  });

  it('uses the open limit while the engine loads', async () => {
    const result = client.execute('RETURN 1');
    result.catch(() => undefined);
    await flush();
    await vi.advanceTimersByTimeAsync(999);
    expect(workers[0]!.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).rejects.toMatchObject({ code: 'timeout' });
    expect(workers[0]!.terminated).toBe(true);
  });

  it('keeps the worker after a rejected statement', async () => {
    const { result, worker } = await start('MATC');
    worker.reply({ ok: false, code: 'query', message: 'syntax error' });
    await expect(result).rejects.toMatchObject({ code: 'query', message: 'syntax error' });
    expect(worker.terminated).toBe(false);

    const next = await start();
    next.worker.succeed();
    await next.result;
    expect(workers).toHaveLength(1);
  });

  it.each(['trap', 'locked', 'open'] as const)('replaces the worker after a %s error', async (code) => {
    const { result, worker } = await start();
    worker.reply({ ok: false, code, message: code });
    await expect(result).rejects.toMatchObject({ code });
    expect(worker.terminated).toBe(true);

    await start();
    expect(workers).toHaveLength(2);
  });

  it('replaces the worker after a worker error', async () => {
    const { result, worker } = await start();
    worker.onerror?.({ message: 'script failed' });
    await expect(result).rejects.toMatchObject({ code: 'crash', message: 'script failed' });
    expect(worker.terminated).toBe(true);
  });

  it('fails a queued call only on its own result', async () => {
    const { result: first, worker } = await start('first');
    const second = client.execute('second');
    await vi.advanceTimersByTimeAsync(100);
    await expect(first).rejects.toMatchObject({ code: 'timeout' });
    expect(worker.terminated).toBe(true);

    workers[1]!.succeed(); // open
    await flush();
    workers[1]!.succeed(6);
    await expect(second).resolves.toMatchObject({ rows: [{ v: 6 }] });
  });

  it('rejects the call in flight on restart()', async () => {
    const { result, worker } = await start();
    client.restart();
    await expect(result).rejects.toMatchObject({ code: 'crash' });
    expect(worker.terminated).toBe(true);
  });
});
