/**
 * The worker side of the protocol: one saved database and any number of scratch
 * databases. worker.ts wires it to Relate and OPFS; tests wire it to in-memory
 * databases in Node.
 */
import type { EngineRequest, EngineResponse } from './protocol';
import { runRequest, thrown, type Database } from './run';

export interface ScratchDatabase extends Database {
  free(): void;
}

export interface HostDeps {
  /** Loads the engine and opens the saved graph. Called again only after a failure. */
  openSaved(module?: WebAssembly.Module): Promise<Database>;
  /** A new, empty in-memory database. Called only after openSaved resolved. */
  openScratch(): ScratchDatabase;
}

const isLocked = (error: unknown): boolean => /storage locked/i.test(String(error));

export function createHost({ openSaved, openScratch }: HostDeps) {
  let saved: Promise<Database> | undefined;
  const scratches = new Map<number, ScratchDatabase>();

  return async function handle(request: EngineRequest): Promise<EngineResponse> {
    const { id } = request;
    let db: Database;
    try {
      db = await (saved ??= openSaved(request.kind === 'open' ? request.module : undefined));
    } catch (error) {
      saved = undefined;
      return {
        id,
        ok: false,
        code: isLocked(error) ? 'locked' : 'open',
        message: error instanceof Error ? error.message : String(error),
      };
    }

    const done: EngineResponse = { id, ok: true, envelopes: [] };
    switch (request.kind) {
      case 'open':
        return done;
      case 'execute':
      case 'script':
        return runRequest(db, request);
      case 'scratch_open':
        if (scratches.has(request.handle)) {
          return { id, ok: false, code: 'engine', message: `scratch database ${request.handle} is already open` };
        }
        try {
          scratches.set(request.handle, openScratch());
          return done;
        } catch (error) {
          return thrown(id, error);
        }
      case 'scratch_execute':
      case 'scratch_script':
      case 'scratch_close': {
        // Never `?? db`: a scratch statement must not reach the saved graph.
        const scratch = scratches.get(request.handle);
        if (!scratch) {
          return { id, ok: false, code: 'engine', message: `unknown scratch database ${request.handle}` };
        }
        if (request.kind === 'scratch_close') {
          scratches.delete(request.handle);
          try {
            scratch.free();
            return done;
          } catch (error) {
            return thrown(id, error);
          }
        }
        return runRequest(
          scratch,
          request.kind === 'scratch_execute'
            ? { id, kind: 'execute', query: request.query, params: request.params }
            : { id, kind: 'script', script: request.script, params: request.params },
        );
      }
    }
  };
}
