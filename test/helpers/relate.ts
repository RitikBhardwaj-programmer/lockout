/** Real Relate WASM in Node: read the .wasm bytes and pass them to init(). */
import init, { RelateDb } from '@relate/relate-wasm';
import { readFileSync } from 'node:fs';
import type { Envelope, Params } from '../../src/engine/protocol';

const wasm = new URL('../../node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url);

/** A fresh in-memory database. OPFS exists only in a browser worker. */
export async function openMemoryDb(): Promise<RelateDb> {
  await init({ module_or_path: readFileSync(wasm) });
  return new RelateDb();
}

export function query(db: RelateDb, cypher: string, params?: Params): Envelope {
  return JSON.parse(db.execute(cypher, params ? JSON.stringify(params) : null)) as Envelope;
}

/** Rows of a statement that must succeed. */
export function rows(db: RelateDb, cypher: string, params?: Params): Record<string, unknown>[] {
  const envelope = query(db, cypher, params);
  if (envelope.error !== null) throw new Error(`${envelope.error}\n${cypher}`);
  return envelope.rows;
}
