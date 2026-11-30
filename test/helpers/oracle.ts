/**
 * Independent reference for the recoverability rules in docs/semantics.md.
 * Plain JS, no Cypher, so a wrong query cannot also make the oracle wrong.
 */
import type { RelateDb } from '@relate/relate-wasm';
import { rows } from './relate';

export type Ref = `Factor:${string}` | `Account:${string}` | `Other:${string}`;

export interface Graph {
  accounts: string[];
  factors: string[];
  paths: { id: string; account: string; needs: Ref[] }[];
}

export interface OracleInput {
  lostFactors?: string[];
  excluded?: string[];
  /** Accounts held from the start (takeover). */
  seeds?: string[];
  /** Factors held; default: every factor not lost. */
  factors?: string[];
}

function heldFactors(graph: Graph, input: OracleInput): Set<string> {
  const lost = new Set(input.lostFactors ?? []);
  return new Set(input.factors ?? graph.factors.filter((f) => !lost.has(f)));
}

/** Round per account, by simultaneous rounds. Seeds are round 0. */
export function oracleRounds(graph: Graph, input: OracleInput = {}): Map<string, number> {
  const factors = heldFactors(graph, input);
  const excluded = new Set(input.excluded ?? []);
  const round = new Map<string, number>((input.seeds ?? []).map((s) => [s, 0]));
  const met = (ref: Ref, have: Map<string, number>) => {
    const [type, id] = splitRef(ref);
    return type === 'Factor' ? factors.has(id) : type === 'Account' ? have.has(id) : false;
  };
  for (let r = 1; ; r++) {
    const snapshot = new Map(round);
    const added = graph.paths
      .filter((p) => !snapshot.has(p.account) && !excluded.has(p.account))
      .filter((p) => p.needs.length > 0 && p.needs.every((n) => met(n, snapshot)))
      .map((p) => p.account);
    if (added.length === 0) return round;
    for (const a of added) round.set(a, r);
  }
}

/**
 * The same set by Knaster-Tarski: the intersection of all closed sets. A set T
 * is closed if every account with a met path (needs met from factors and T) is
 * in T. Different algorithm, same answer if the code is a least fixpoint.
 * Exponential: use only with <= 12 non-excluded accounts.
 */
export function oracleTarski(graph: Graph, input: OracleInput = {}): Set<string> {
  const factors = heldFactors(graph, input);
  const excluded = new Set(input.excluded ?? []);
  const seeds = new Set(input.seeds ?? []);
  const free = graph.accounts.filter((a) => !excluded.has(a) && !seeds.has(a));
  if (free.length > 12) throw new Error('oracleTarski: too many accounts');
  let result: Set<string> | undefined;
  for (let mask = 0; mask < 1 << free.length; mask++) {
    const t = new Set([...seeds, ...free.filter((_, i) => mask & (1 << i))]);
    const closed = graph.paths.every((p) => {
      if (excluded.has(p.account) || p.needs.length === 0) return true;
      const ok = p.needs.every((n) => {
        const [type, id] = splitRef(n);
        return type === 'Factor' ? factors.has(id) : type === 'Account' ? t.has(id) : false;
      });
      return !ok || t.has(p.account);
    });
    if (closed) result = result ? new Set([...result].filter((a) => t.has(a))) : t;
  }
  return result ?? new Set();
}

/**
 * True if no account outside `set` has a met path (needs met from factors and
 * `set`). A cheap necessary condition for any graph size; with the round order
 * from oracleRounds it pins down the least fixpoint.
 */
export function isClosed(graph: Graph, input: OracleInput, set: Set<string>): boolean {
  const factors = heldFactors(graph, input);
  const excluded = new Set(input.excluded ?? []);
  return graph.paths.every((p) => {
    if (excluded.has(p.account) || p.needs.length === 0 || set.has(p.account)) return true;
    return !p.needs.every((n) => {
      const [type, id] = splitRef(n);
      return type === 'Factor' ? factors.has(id) : type === 'Account' ? set.has(id) : false;
    });
  });
}

export function splitRef(ref: string): [string, string] {
  const at = ref.indexOf(':');
  return [ref.slice(0, at), ref.slice(at + 1)];
}

/** Reads the graph back out of Relate, for the oracle. */
export function dumpGraph(db: RelateDb): Graph {
  const accounts = rows(db, 'MATCH (a:Account) RETURN a.id AS id ORDER BY id').map((r) => String(r.id));
  const factors = rows(db, 'MATCH (f:Factor) RETURN f.id AS id ORDER BY id').map((r) => String(r.id));
  const raw = rows(
    db,
    `MATCH (a:Account)-[:HAS_PATH]->(p:RecoveryPath) OPTIONAL MATCH (p)-[:NEEDS]->(n)
     RETURN a.id AS account, p.id AS path, n.id AS need,
       CASE WHEN n IS NULL THEN null WHEN n:Factor THEN 'Factor' WHEN n:Account THEN 'Account' ELSE 'Other' END AS type
     ORDER BY path`,
  );
  const paths = new Map<string, Graph['paths'][number]>();
  for (const r of raw) {
    const id = String(r.path);
    const entry = paths.get(id) ?? { id, account: String(r.account), needs: [] };
    if (r.need !== null) entry.needs.push(`${String(r.type)}:${String(r.need)}` as Ref);
    paths.set(id, entry);
  }
  return { accounts, factors, paths: [...paths.values()] };
}

/** Emits a graph as a Cypher script (one statement per node or path). */
export function toCypher(graph: Graph): string {
  const s: string[] = [];
  for (const a of graph.accounts) s.push(`CREATE (:Account {id:'${a}', name:'${a}'})`);
  for (const f of graph.factors) s.push(`CREATE (:Factor {id:'${f}', name:'${f}', kind:'password', location:'memory'})`);
  for (const p of graph.paths) {
    const matches = [`(a:Account {id:'${p.account}'})`];
    const edges = [`(a)-[:HAS_PATH]->(p:RecoveryPath {id:'${p.id}'})`];
    p.needs.forEach((ref, i) => {
      const [type, id] = splitRef(ref);
      matches.push(`(n${i}:${type} {id:'${id}'})`);
      edges.push(`(p)-[:NEEDS]->(n${i})`);
    });
    s.push(`MATCH ${matches.join(', ')} CREATE ${edges.join(', ')}`);
  }
  return `${s.join(';\n')};`;
}

/** Small seeded PRNG (mulberry32), so random graphs repeat. */
export function prng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random graph: dense in account needs, so cycles and chains are common. */
export function randomGraph(seed: number, accounts = 8, factors = 4): Graph {
  const rand = prng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
  const a = Array.from({ length: accounts }, (_, i) => `a${i}`);
  const f = Array.from({ length: factors }, (_, i) => `f${i}`);
  const paths: Graph['paths'] = [];
  for (const account of a) {
    const count = Math.floor(rand() * 3); // 0, 1 or 2 paths
    for (let k = 0; k < count; k++) {
      const needCount = Math.floor(rand() * 3); // 0..2 needs: empty paths included
      const needs = new Set<Ref>();
      for (let n = 0; n < needCount; n++) {
        needs.add(rand() < 0.55 ? `Account:${pick(a)}` : `Factor:${pick(f)}`);
      }
      paths.push({ id: `${account}.p${k}`, account, needs: [...needs] });
    }
  }
  return { accounts: a, factors: f, paths };
}
