/**
 * Page-side engine wrapper. It sends one request at a time. The browser build of
 * Relate has no statement timeout, so a call that runs too long is stopped by
 * terminating the worker. The next call starts a new worker, which reloads the
 * saved graph from OPFS. Scratch databases live only as long as their worker.
 * Every statement is reported to `onCall`, which feeds the inspect drawer.
 */
import type { Envelope, EngineErrorCode, EngineRequest, EngineResponse, Params } from './protocol';

export interface WorkerLike {
  postMessage(request: EngineRequest): void;
  terminate(): void;
  onmessage: ((event: { data: EngineResponse }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
}

/** One statement or script the engine was asked to run. */
export interface EngineCall {
  target: 'saved' | 'scratch';
  kind: 'execute' | 'script';
  /** The Cypher text; for a script, the whole script. */
  text: string;
  params?: Params;
  /** One per statement run. Absent when the call failed. */
  envelopes?: Envelope[];
  /** Engine error envelopes carry no elapsed_ms, so a failed call has only this. */
  error?: { code: EngineErrorCode; message: string };
}

export interface EngineOptions {
  /** Limit for one statement or script. */
  timeoutMs?: number;
  /** Limit for loading the WASM file and opening the store. */
  openTimeoutMs?: number;
  /** Gives the compiled WASM module that each new worker receives. */
  loadModule?: () => Promise<WebAssembly.Module>;
  onCall?: (call: EngineCall) => void;
}

/** An empty in-memory database in the worker. It cannot reach the saved graph. */
export interface ScratchSession {
  execute(query: string, params?: Params): Promise<Envelope>;
  executeScript(script: string, timeoutMs?: number): Promise<Envelope[]>;
  /** Frees the database. Safe to call after the worker is gone. */
  close(): Promise<void>;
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

interface Reply {
  envelopes: Envelope[];
  /** Which worker answered; a scratch database exists only in that one. */
  generation: number;
}

function describe(request: NewRequest): Omit<EngineCall, 'envelopes' | 'error'> | undefined {
  switch (request.kind) {
    case 'execute':
      return { target: 'saved', kind: 'execute', text: request.query, params: request.params };
    case 'script':
      return { target: 'saved', kind: 'script', text: request.script, params: request.params };
    case 'scratch_execute':
      return { target: 'scratch', kind: 'execute', text: request.query, params: request.params };
    case 'scratch_script':
      return { target: 'scratch', kind: 'script', text: request.script, params: request.params };
    default:
      return undefined;
  }
}

export class EngineClient {
  private worker: WorkerLike | undefined;
  /** Counts the workers started; each scratch session remembers its own. */
  private generation = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  private nextScratch = 1;
  private abortPending: ((error: EngineError) => void) | undefined;
  private readonly spawn: () => WorkerLike;
  private readonly timeoutMs: number;
  private readonly openTimeoutMs: number;
  private readonly loadModule: EngineOptions['loadModule'];
  private readonly onCall: EngineOptions['onCall'];

  constructor(spawn: () => WorkerLike, options: EngineOptions = {}) {
    this.spawn = spawn;
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.openTimeoutMs = options.openTimeoutMs ?? 20000;
    this.loadModule = options.loadModule;
    this.onCall = options.onCall;
  }

  /** Runs one Cypher statement on the saved graph. Rejects with EngineError. */
  async execute(query: string, params?: Params, timeoutMs?: number): Promise<Envelope> {
    const { envelopes } = await this.enqueue({ kind: 'execute', query, params }, timeoutMs);
    return envelopes[0]!;
  }

  /** Runs a script on the saved graph. Not atomic: statements before a failed one stay applied. */
  async executeScript(script: string, params?: Params, timeoutMs?: number): Promise<Envelope[]> {
    return (await this.enqueue({ kind: 'script', script, params }, timeoutMs)).envelopes;
  }

  /** Opens a scratch database. It is lost, and its calls reject, when the worker is replaced. */
  async openScratch(): Promise<ScratchSession> {
    const handle = this.nextScratch++;
    const { generation } = await this.enqueue({ kind: 'scratch_open', handle });
    const send = (request: NewRequest, timeoutMs?: number) => this.enqueue(request, timeoutMs, generation);
    return {
      execute: async (query, params) =>
        (await send({ kind: 'scratch_execute', handle, query, params })).envelopes[0]!,
      executeScript: async (script, timeoutMs) =>
        (await send({ kind: 'scratch_script', handle, script }, timeoutMs)).envelopes,
      close: async () => {
        if (!this.worker || this.generation !== generation) return;
        await send({ kind: 'scratch_close', handle }).catch((error: unknown) => {
          // The worker went away while this call waited: the database went with it.
          if (this.generation === generation && this.worker) throw error;
        });
      },
    };
  }

  /** Terminates the worker. A call in flight rejects; the next call starts a new worker. */
  restart(): void {
    this.abortPending?.(new EngineError('crash', 'the engine was restarted'));
    this.discard();
  }

  private enqueue(request: NewRequest, timeoutMs = this.timeoutMs, scratchOf?: number): Promise<Reply> {
    const result = this.tail.then(async () => {
      if (scratchOf !== undefined && (!this.worker || this.generation !== scratchOf)) {
        throw new EngineError('crash', 'the scratch database was lost when the engine restarted');
      }
      if (!this.worker) await this.start();
      const call = describe(request);
      try {
        const envelopes = await this.send(request, timeoutMs);
        if (call) this.onCall?.({ ...call, envelopes });
        return { envelopes, generation: this.generation };
      } catch (error) {
        if (call && error instanceof EngineError) {
          this.onCall?.({ ...call, error: { code: error.code, message: error.message } });
        }
        throw error;
      }
    });
    this.tail = result.catch(() => undefined);
    return result;
  }

  private async start(): Promise<void> {
    let module: WebAssembly.Module | undefined;
    if (this.loadModule) {
      try {
        module = await this.loadModule();
      } catch (error) {
        throw new EngineError('open', error instanceof Error ? error.message : String(error));
      }
    }
    this.worker = this.spawn();
    this.generation++;
    await this.send({ kind: 'open', ...(module && { module }) }, this.openTimeoutMs);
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
