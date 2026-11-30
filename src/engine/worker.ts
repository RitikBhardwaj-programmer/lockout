/** Dedicated worker that owns the only RelateDb of this tab. OPFS works nowhere else. */
import init, { RelateDb } from '@relate/relate-wasm';
import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';
import type { EngineRequest, EngineResponse } from './protocol';
import { runRequest } from './run';

const DB_URI = 'opfs://lockout';
// A reload or a restart can reach the store before the old worker released it.
// Chromium takes about 2 s to tear down a worker that was busy when terminated,
// so wait up to 6 s before reporting that another tab holds the store.
const LOCK_ATTEMPTS = 40;
const LOCK_DELAY_MS = 150;

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<EngineRequest>) => void) | null;
  postMessage(response: EngineResponse): void;
};

let database: Promise<RelateDb> | undefined;

const isLocked = (error: unknown): boolean => /storage locked/i.test(String(error));

async function open(): Promise<RelateDb> {
  await init({ module_or_path: wasmUrl });
  for (let attempt = 1; ; attempt++) {
    try {
      return await RelateDb.open(DB_URI);
    } catch (error) {
      if (!isLocked(error) || attempt >= LOCK_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, LOCK_DELAY_MS));
    }
  }
}

async function handle(request: EngineRequest): Promise<EngineResponse> {
  let db: RelateDb;
  try {
    db = await (database ??= open());
  } catch (error) {
    database = undefined;
    return {
      id: request.id,
      ok: false,
      code: isLocked(error) ? 'locked' : 'open',
      message: error instanceof Error ? error.message : String(error),
    };
  }
  if (request.kind === 'open') return { id: request.id, ok: true, envelopes: [] };
  return runRequest(db, request);
}

scope.onmessage = (event) => {
  void handle(event.data).then((response) => scope.postMessage(response));
};
