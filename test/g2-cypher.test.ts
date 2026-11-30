/**
 * Gate G2, part 1: which Cypher the fixpoint and the cycle search can use.
 * Each query is checked for the right rows, not only for "no error".
 * The graph here is a probe, not the Stage 2 fixture.
 */
import type { RelateDb } from '@relate/relate-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { openMemoryDb, query, rows } from './helpers/relate';

// a <-> b recover only through each other. c needs f AND g. d needs f OR g. n has no path.
const PROBE_GRAPH = `
CREATE (a:Account {id:'a'}), (b:Account {id:'b'}), (c:Account {id:'c'}), (d:Account {id:'d'}), (:Account {id:'n'}),
  (f:Factor {id:'f'}), (g:Factor {id:'g'}),
  (a)-[:HAS_PATH]->(pa:RecoveryPath {id:'pa'})-[:NEEDS]->(b),
  (b)-[:HAS_PATH]->(pb:RecoveryPath {id:'pb'})-[:NEEDS]->(a),
  (c)-[:HAS_PATH]->(pc:RecoveryPath {id:'pc'})-[:NEEDS]->(f),
  (pc)-[:NEEDS]->(g),
  (d)-[:HAS_PATH]->(pd1:RecoveryPath {id:'pd1'})-[:NEEDS]->(f),
  (d)-[:HAS_PATH]->(pd2:RecoveryPath {id:'pd2'})-[:NEEDS]->(g)`;

describe('G2: Cypher support in Relate WASM', () => {
  let db: RelateDb;
  beforeAll(async () => {
    db = await openMemoryDb();
    rows(db, PROBE_GRAPH);
  });

  const ids = (cypher: string, available: string[] = []) =>
    rows(db, cypher, { available }).map((row) => row.id);

  /** Accounts with a path whose needs are all in $available, written four ways. */
  const AND_OR_FORMS: [string, string][] = [
    [
      'nested NOT EXISTS {}',
      `MATCH (a:Account)
       WHERE EXISTS { MATCH (a)-[:HAS_PATH]->(p) WHERE NOT EXISTS { MATCH (p)-[:NEEDS]->(n) WHERE NOT n.id IN $available } }
       RETURN a.id AS id ORDER BY id`,
    ],
    [
      'all() over a pattern comprehension',
      `MATCH (a:Account)-[:HAS_PATH]->(p)
       WHERE all(x IN [(p)-[:NEEDS]->(n) | n.id] WHERE x IN $available)
       RETURN DISTINCT a.id AS id ORDER BY id`,
    ],
    [
      'COUNT {}',
      `MATCH (a:Account)-[:HAS_PATH]->(p)
       WHERE COUNT { MATCH (p)-[:NEEDS]->(n) WHERE NOT n.id IN $available } = 0
       RETURN DISTINCT a.id AS id ORDER BY id`,
    ],
    [
      'COLLECT {} + all()',
      `MATCH (a:Account)-[:HAS_PATH]->(p)
       WITH a, COLLECT { MATCH (p)-[:NEEDS]->(n) RETURN n.id } AS needs
       WHERE all(x IN needs WHERE x IN $available)
       RETURN DISTINCT a.id AS id ORDER BY id`,
    ],
  ];

  describe.each(AND_OR_FORMS)('%s', (_name, cypher) => {
    it.each([
      [[], []],
      [['f'], ['d']],
      [['g'], ['d']],
      [['f', 'g'], ['c', 'd']],
      [['a'], ['b']],
    ])('available %j gives %j', (available, expected) => {
      expect(ids(cypher, available)).toEqual(expected);
    });
  });

  it('vacuous truth: a path with no needs satisfies every form (Stage 2 must decide this case)', () => {
    rows(db, "CREATE (:Account {id:'z'})-[:HAS_PATH]->(:RecoveryPath {id:'pz'})");
    try {
      for (const [, cypher] of AND_OR_FORMS) expect(ids(cypher)).toEqual(['z']);
    } finally {
      rows(db, "MATCH (n) WHERE n.id IN ['z', 'pz'] DETACH DELETE n");
    }
  });

  it('CALL {} subquery with an imported variable', () => {
    const cypher = `MATCH (p:RecoveryPath)
      CALL { WITH p MATCH (p)-[:NEEDS]->(n) RETURN count(n) AS total }
      WITH p, total WHERE total = 2 RETURN p.id AS id`;
    expect(ids(cypher)).toEqual(['pc']);
  });

  it('variable-length *1..8 finds the accounts on a cycle, with the end bound to the start', () => {
    const cypher = 'MATCH (a:Account)-[:HAS_PATH|NEEDS*1..8]->(a) RETURN DISTINCT a.id AS id ORDER BY id';
    expect(ids(cypher)).toEqual(['a', 'b']);
  });

  it('variable-length paths report their length and respect the upper bound', () => {
    const reach = (bound: number) =>
      rows(db, `MATCH p = (:Account {id:'a'})-[:HAS_PATH|NEEDS*1..${bound}]->(x:Account) RETURN x.id AS id, length(p) AS hops ORDER BY hops`);
    expect(reach(1)).toEqual([]);
    expect(reach(2)).toEqual([{ id: 'b', hops: 2 }]);
    expect(reach(8)).toEqual([
      { id: 'b', hops: 2 },
      { id: 'a', hops: 4 },
    ]);
  });

  it('one account step is two hops, so *1..8 covers cycles of at most 4 accounts', () => {
    // Each account step is HAS_PATH then NEEDS. Build a 5-account ring and look for it.
    rows(db, "UNWIND range(0, 4) AS i CREATE (:Ring {i:i})");
    rows(db, 'MATCH (a:Ring), (b:Ring) WHERE b.i = (a.i + 1) % 5 CREATE (a)-[:HAS_PATH]->(:RingPath)-[:NEEDS]->(b)');
    const found = (bound: number) =>
      rows(db, `MATCH (a:Ring)-[:HAS_PATH|NEEDS*1..${bound}]->(a) RETURN DISTINCT a.i AS i`).length;
    expect(found(8)).toBe(0);
    expect(found(10)).toBe(5);
    rows(db, 'MATCH (n) WHERE n:Ring OR n:RingPath DETACH DELETE n');
  });

  it('reports errors in result.error without throwing', () => {
    for (const cypher of ['MATC (n) RETURN n', 'RETURN 1/0 AS x']) {
      const envelope = query(db, cypher);
      expect(envelope.error).toEqual(expect.any(String));
      expect(envelope.rows).toEqual([]);
      expect(envelope.elapsed_ms).toBeUndefined();
    }
  });

  it('fills plan only for EXPLAIN and PROFILE', () => {
    const statement = 'MATCH (a:Account) RETURN a.id AS id';
    expect(query(db, statement).plan).toBeNull();
    expect(query(db, `EXPLAIN ${statement}`)).toMatchObject({ rows: [], plan: { profiled: false } });
    const profiled = query(db, `PROFILE ${statement}`);
    expect(profiled.plan).toMatchObject({ profiled: true });
    expect(profiled.rows.length).toBeGreaterThan(0);
    expect(profiled.elapsed_ms).toEqual(expect.any(Number));
  });

  it('enforces a uniqueness constraint', () => {
    rows(db, 'CREATE CONSTRAINT account_id IF NOT EXISTS FOR (a:Account) REQUIRE a.id IS UNIQUE');
    expect(query(db, "CREATE (:Account {id:'a'})").error).toMatch(/uniqueness/i);
  });

  it('has no BEGIN statement, and execute() takes one statement only', () => {
    expect(query(db, 'BEGIN').error).toEqual(expect.any(String));
    expect(query(db, 'RETURN 1 AS a; RETURN 2 AS b').error).toEqual(expect.any(String));
  });
});
