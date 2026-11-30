/** The browser engine: a client wired to the real worker. */
import { EngineClient, type EngineOptions, type WorkerLike } from './client';

export function createEngine(options?: EngineOptions): EngineClient {
  return new EngineClient(
    () =>
      new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike,
    options,
  );
}
