/** Dedicated worker that owns every RelateDb of this tab. OPFS works nowhere else. */
import init, { RelateDb } from '@relate/relate-wasm';
import { createHost } from './host';
import type { EngineRequest, EngineResponse } from './protocol';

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

const handle = createHost({
  async openSaved(module) {
    // The page compiles the WASM file once and sends it, so a restarted worker
    // makes no network request.
    await init(module ? { module_or_path: module } : undefined);
    for (let attempt = 1; ; attempt++) {
      try {
        return await RelateDb.open(DB_URI);
      } catch (error) {
        if (!/storage locked/i.test(String(error)) || attempt >= LOCK_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, LOCK_DELAY_MS));
      }
    }
  },
  openScratch: () => new RelateDb(),
});

scope.onmessage = (event) => {
  void handle(event.data).then((response) => scope.postMessage(response));
};
