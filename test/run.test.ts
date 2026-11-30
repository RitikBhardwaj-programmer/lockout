import type { RelateDb } from '@relate/relate-wasm';
import { beforeEach, describe, expect, it } from 'vitest';
import { runRequest, type Database } from '../src/engine/run';
import { openMemoryDb, rows } from './helpers/relate';

describe('runRequest on real Relate', () => {
  let db: RelateDb;
  beforeEach(async () => {
    db = await openMemoryDb();
  });

  it('returns the parsed envelope with parameters applied', () => {
    const response = runRequest(db, { id: 1, kind: 'execute', query: 'RETURN $x AS x', params: { x: 'hi' } });
    expect(response).toMatchObject({ id: 1, ok: true, envelopes: [{ columns: ['x'], rows: [{ x: 'hi' }] }] });
  });

  it('turns result.error into a query error (execute does not throw)', () => {
    const response = runRequest(db, { id: 2, kind: 'execute', query: 'MATC (n) RETURN n' });
    expect(response).toMatchObject({ id: 2, ok: false, code: 'query' });
  });

  it('returns one envelope per script statement', () => {
    const response = runRequest(db, { id: 3, kind: 'script', script: 'CREATE (:A); MATCH (a:A) RETURN count(a) AS c;' });
    expect(response).toMatchObject({ ok: true, envelopes: [{}, { rows: [{ c: 1 }] }] });
  });

  it('names the failed statement and leaves earlier statements applied', () => {
    const script = "CREATE (:A); BOGUS; CREATE (:B);";
    const response = runRequest(db, { id: 4, kind: 'script', script });
    expect(response).toMatchObject({ ok: false, code: 'query' });
    expect(response.ok ? '' : response.message).toMatch(/^statement 2: /);
    expect(rows(db, 'MATCH (n) RETURN labels(n) AS l')).toEqual([{ l: ['A'] }]);
  });

  const throwing = (error: Error): Database => ({
    execute: () => {
      throw error;
    },
    executeScript: () => {
      throw error;
    },
  });

  it.each([
    new WebAssembly.RuntimeError('unreachable'),
    new Error('Maximum call stack size exceeded'),
    new Error('recursive use of an object detected which would lead to unsafe aliasing in rust'),
  ])('reports a trap: $message', (error) => {
    const response = runRequest(throwing(error), { id: 5, kind: 'execute', query: 'RETURN 1' });
    expect(response).toMatchObject({ ok: false, code: 'trap' });
  });

  it('reports any other thrown error as an engine error', () => {
    const response = runRequest(throwing(new Error('disk full')), { id: 6, kind: 'execute', query: 'RETURN 1' });
    expect(response).toMatchObject({ ok: false, code: 'engine', message: 'disk full' });
  });
});
