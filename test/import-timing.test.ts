/**
 * Import at the size caps: the replace statement must stay far below the 30 s
 * IMPORT_TIMEOUT_MS, so the worker is never ended in the middle of a write.
 * Node timing; the browser is slower, so the margin must be large.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_IMPORT_NODES,
  MAX_IMPORT_RELATIONSHIPS,
  countGraph,
  prepareImport,
  replaceGraph,
} from '../src/app/transfer';
import { hostEngine } from './helpers/host-worker';
import { toQuery } from './helpers/relate';

/** A valid Lockout graph with exactly the maximum nodes and relationships. */
function maxGraph(): string {
  const accounts = 1000;
  const factors = 500;
  const paths = MAX_IMPORT_NODES - accounts - factors; // 3500
  const needsPerPath = Math.floor((MAX_IMPORT_RELATIONSHIPS - paths) / paths); // 4
  const extra = MAX_IMPORT_RELATIONSHIPS - paths - paths * needsPerPath; // 2000 paths get one more
  return [
    `UNWIND range(0, ${accounts - 1}) AS i CREATE (:Account {id: 'a' + toString(i), name: 'Account ' + toString(i)})`,
    `UNWIND range(0, ${factors - 1}) AS i CREATE (:Factor {id: 'f' + toString(i), name: 'F', kind: 'password', location: 'memory'})`,
    `UNWIND range(0, ${paths - 1}) AS i MATCH (a:Account {id: 'a' + toString(i % ${accounts})})
     CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id: 'p' + toString(i)})`,
    `UNWIND range(0, ${paths - 1}) AS i UNWIND range(0, ${needsPerPath - 1}) AS k
     MATCH (p:RecoveryPath {id: 'p' + toString(i)}), (f:Factor {id: 'f' + toString((i * 7 + k) % ${factors})})
     CREATE (p)-[:NEEDS]->(f)`,
    `UNWIND range(0, ${extra - 1}) AS i
     MATCH (p:RecoveryPath {id: 'p' + toString(i)}), (a:Account {id: 'a' + toString((i + 1) % ${accounts})})
     CREATE (p)-[:NEEDS]->(a)`,
  ].join(';\n') + ';';
}

describe('import at the size caps', () => {
  it('prepares and replaces well under the timeout', async () => {
    const host = await hostEngine({ timeoutMs: 120_000 });
    const q = toQuery(host.saved);
    let t = performance.now();
    const prepared = await prepareImport(host.engine, maxGraph());
    const prepareMs = performance.now() - t;
    expect(prepared.counts).toMatchObject({ nodes: MAX_IMPORT_NODES, relationships: MAX_IMPORT_RELATIONSHIPS });

    t = performance.now();
    await replaceGraph(host.engine, prepared);
    const replaceMs = performance.now() - t;
    expect(await countGraph(q)).toEqual(prepared.counts);

    console.log(`import at caps: prepare ${prepareMs.toFixed(0)} ms, replace ${replaceMs.toFixed(0)} ms`);
    // Half the 30 s timeout. Measured alone: 4.5 to 4.7 s on the dev laptop,
    // 7.5 s on a slower one (see docs/semantics.md).
    expect(replaceMs).toBeLessThan(15_000);
  }, 180_000);
});
