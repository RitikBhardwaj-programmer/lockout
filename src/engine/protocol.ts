/** Messages between the page (client.ts) and the engine worker (worker.ts). */

/** Relate's wire envelope. An error envelope carries only columns, rows, stats and error. */
export interface Envelope {
  columns: string[];
  columnTypes?: string[];
  rows: Record<string, unknown>[];
  stats: Record<string, number>;
  /** Engine errors arrive here; `execute()` does not throw for them. */
  error: string | null;
  elapsed_ms?: number;
  /** Filled only for EXPLAIN and PROFILE. */
  plan?: unknown;
}

export type Params = Record<string, unknown>;

export type EngineRequest =
  | { id: number; kind: 'open' }
  | { id: number; kind: 'execute'; query: string; params?: Params }
  | { id: number; kind: 'script'; script: string; params?: Params };

export type EngineErrorCode =
  | 'query' // the engine rejected a statement; the instance is still usable
  | 'engine' // a call threw something that is not a trap; still usable
  | 'trap' // the WASM instance is dead
  | 'locked' // another tab holds the OPFS store
  | 'open' // the engine or the store could not be opened
  | 'timeout' // the client gave up and terminated the worker
  | 'crash'; // the worker itself failed

export type EngineResponse =
  | { id: number; ok: true; envelopes: Envelope[] }
  | { id: number; ok: false; code: EngineErrorCode; message: string };
