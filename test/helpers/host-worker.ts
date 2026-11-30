/**
 * An in-process stand-in for worker.ts on REAL Relate WASM: the same host, with
 * an in-memory database where the browser has opfs://lockout.
 */
import type { RelateDb } from '@relate/relate-wasm';
import { EngineClient, type EngineOptions, type WorkerLike } from '../../src/engine/client';
import { createHost } from '../../src/engine/host';
import { openMemoryDb } from './relate';

export interface HostEngine {
  engine: EngineClient;
  /** The stand-in for the saved graph. It survives a worker restart, as OPFS does. */
  saved: RelateDb;
  /** Scratch databases created, in order, with a flag set when each is freed. */
  scratches: { db: RelateDb; freed: boolean }[];
  /** How many workers were started. */
  workers(): number;
}

export async function hostEngine(options?: EngineOptions): Promise<HostEngine> {
  const saved = await openMemoryDb();
  const Database = saved.constructor as new () => RelateDb;
  const scratches: HostEngine['scratches'] = [];
  let workers = 0;

  const spawn = (): WorkerLike => {
    workers++;
    let alive = true;
    const handle = createHost({
      openSaved: async () => saved,
      openScratch: () => {
        const db = new Database();
        const entry = { db, freed: false };
        scratches.push(entry);
        return {
          execute: (query, params) => db.execute(query, params),
          executeScript: (script, params) => db.executeScript(script, params),
          free: () => {
            entry.freed = true;
            db.free();
          },
        };
      },
    });
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(request) {
        void handle(request).then((data) => {
          if (alive) worker.onmessage?.({ data });
        });
      },
      terminate() {
        alive = false;
      },
    };
    return worker;
  };

  return { engine: new EngineClient(spawn, options), saved, scratches, workers: () => workers };
}
