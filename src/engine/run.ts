/** Runs one statement or script against an open database. Free of worker APIs, so tests use it in Node. */
import { isWasmTrap } from '@relate/relate-wasm/trap.js';
import type { Envelope, EngineResponse, Params } from './protocol';

export interface Database {
  execute(query: string, paramsJson?: string | null): string;
  executeScript(script: string, paramsJson?: string | null): string[];
}

export type Statement = { id: number; params?: Params } & (
  | { kind: 'execute'; query: string }
  | { kind: 'script'; script: string }
);

/** A thrown value as a response: a trap kills the instance, anything else does not. */
export function thrown(id: number, error: unknown): EngineResponse {
  return {
    id,
    ok: false,
    code: isWasmTrap(error) ? 'trap' : 'engine',
    message: error instanceof Error ? error.message : String(error),
  };
}

export function runRequest(db: Database, request: Statement): EngineResponse {
  const { id } = request;
  try {
    const params = request.params ? JSON.stringify(request.params) : null;
    const raw =
      request.kind === 'execute'
        ? [db.execute(request.query, params)]
        : db.executeScript(request.script, params);
    const envelopes = raw.map((json) => JSON.parse(json) as Envelope);

    // A script stops at its first error. Earlier statements stay applied.
    const failed = envelopes.findIndex((envelope) => envelope.error !== null);
    if (failed !== -1) {
      const reason = envelopes[failed]!.error!;
      const message = request.kind === 'script' ? `statement ${failed + 1}: ${reason}` : reason;
      return { id, ok: false, code: 'query', message };
    }
    return { id, ok: true, envelopes };
  } catch (error) {
    return thrown(id, error);
  }
}
