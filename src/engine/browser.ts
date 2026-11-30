/** The browser engine: a client wired to the real worker. */
import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';
import { EngineClient, type EngineOptions, type WorkerLike } from './client';
// Inline: a restarted worker starts from memory, with no network request (AC10).
import EngineWorker from './worker.ts?worker&inline';

/** Size of relate_bg.wasm 1.4.0, for the progress bar (a server may not send a usable length). */
export const WASM_BYTES = 7_166_602;

/**
 * Downloads and compiles the engine once for the life of the page. Every worker
 * gets the compiled module. A failed load is tried again on the next call.
 */
export function moduleLoader(onProgress?: (loaded: number) => void): () => Promise<WebAssembly.Module> {
  let module: Promise<WebAssembly.Module> | undefined;

  async function load(): Promise<WebAssembly.Module> {
    const response = await fetch(wasmUrl);
    if (!response.ok || !response.body) {
      throw new Error(`the database engine file could not be loaded (HTTP ${response.status})`);
    }
    let loaded = 0;
    const counted = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          loaded += chunk.byteLength;
          onProgress?.(loaded);
          controller.enqueue(chunk);
        },
      }),
    );
    return WebAssembly.compileStreaming(new Response(counted, { headers: { 'content-type': 'application/wasm' } }));
  }

  return () =>
    (module ??= load().catch((error: unknown) => {
      module = undefined;
      throw error;
    }));
}

export function createEngine(options?: EngineOptions): EngineClient {
  return new EngineClient(() => new EngineWorker() as unknown as WorkerLike, options);
}
