/**
 * Page-side engine wrapper. It sends one request at a time. The browser build of
 * Relate has no statement timeout, so a call that runs too long is stopped by
 * terminating the worker. The next call starts a new worker, which reloads the
 * saved graph from OPFS.
 */
import type { Envelope, EngineErrorCode, EngineRequest, EngineResponse, Params } from './protocol';

export interface WorkerLike {
  postMessage(request: EngineRequest): void;
  terminate(): void;
  onmessage: ((event: { data: EngineResponse }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
}

export interface EngineOptions {
  /** Limit for one statement or script. */
  timeoutMs?: number;
  /** Limit for loading the WASM file and opening the store. */
  openTimeoutMs?: number;
}

export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, message: string) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
  }
}

/** After these errors the instance still works. After any other error the worker is replaced. */
const KEEPS_WORKER: ReadonlySet<EngineErrorCode> = new Set(['query', 'engine']);

/** Omit<> applied to each member of a union, so `kind` still tells them apart. */
type WithoutId<R> = R extends unknown ? Omit<R, 'id'> : never;
type NewRequest = WithoutId<EngineRequest>;

export class EngineClient {
  private worker: WorkerLike | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  private abortPending: ((error: EngineError) => void) | undefined;
  private readonly spawn: () => WorkerLike;
  private readonly timeoutMs: number;
  private readonly openTimeoutMs: number;

  constructor(spawn: () => WorkerLike, options: EngineOptions = {}) {
    this.spawn = spawn;
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.openTimeoutMs = options.openTimeoutMs ?? 20000;
  }

  /** Runs one Cypher statement. Rejects with EngineError. */
  async execute(query: string, params?: Params, timeoutMs?: number): Promise<Envelope> {
    const envelopes = await this.enqueue({ kind: 'execute', query, params }, timeoutMs);
    return envelopes[0]!;
  }

  /** Runs a script of statements. Not atomic: statements before a failed one stay applied. */
  executeScript(script: string, params?: Params, timeoutMs?: number): Promise<Envelope[]> {
    return this.enqueue({ kind: 'script', script, params }, timeoutMs);
  }

  /** Terminates the worker. A call in flight rejects; the next call starts a new worker. */
  restart(): void {
    this.abortPending?.(new EngineError('crash', 'the engine was restarted'));
    this.discard();
  }

  private enqueue(request: NewRequest, timeoutMs = this.timeoutMs): Promise<Envelope[]> {
    const result = this.tail.then(async () => {
      if (!this.worker) {
        this.worker = this.spawn();
        await this.send({ kind: 'open' }, this.openTimeoutMs);
      }
      return this.send(request, timeoutMs);
    });
    this.tail = result.catch(() => undefined);
    return result;
  }

  private send(request: NewRequest, timeoutMs: number): Promise<Envelope[]> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new EngineError('crash', 'the engine was restarted'));
    const id = this.nextId++;

    return new Promise<Envelope[]>((resolve, reject) => {
      const settle = () => {
        clearTimeout(timer);
        this.abortPending = undefined;
        worker.onmessage = null;
        worker.onerror = null;
      };
      const fail = (error: EngineError) => {
        settle();
        if (!KEEPS_WORKER.has(error.code)) this.discard();
        reject(error);
      };
      const timer = setTimeout(
        () => fail(new EngineError('timeout', `no answer within ${timeoutMs} ms; the engine was restarted`)),
        timeoutMs,
      );

      this.abortPending = fail;
      worker.onmessage = ({ data }) => {
        if (data.id !== id) return;
        if (!data.ok) return fail(new EngineError(data.code, data.message));
        settle();
        resolve(data.envelopes);
      };
      worker.onerror = (event) => fail(new EngineError('crash', event.message || 'the engine worker failed'));
      try {
        worker.postMessage({ ...request, id } as EngineRequest);
      } catch (error) {
        // A parameter that cannot be copied to the worker. Nothing was sent.
        fail(new EngineError('engine', error instanceof Error ? error.message : String(error)));
      }
    });
  }

  private discard(): void {
    this.worker?.terminate();
    this.worker = undefined;
  }
}
