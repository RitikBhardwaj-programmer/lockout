# Relate WASM notes (Stage 1 gates)

Measured 2026-11-30 with `@relate/relate-wasm` 1.4.0 on Windows 11, Node 24.22.1 and the Chromium 156 browser pane of the Claude desktop app. Vite 8.4.0, TypeScript 7.0.2, vitest 5.1.2.

## Gate results

| Gate | Result | Evidence |
|---|---|---|
| G1: dedicated worker, `opfs://lockout`, data survives a reload | **Pass** | Browser pane check below |
| G2: Cypher for the fixpoint and cycles, 30 rounds under 1 s | **Pass** | `test/g2-cypher.test.ts`, `test/g2-timing.test.ts` |

The spec's fallback (one-hop queries and a JS loop) is **not needed**. It also works, and a test keeps it measured.

## G1: browser check (manual, not in `npm test`)

| Step | Observed |
|---|---|
| Write 3 rows, load the page again | All 3 rows with the same timestamps; a `window` marker was gone, so the page was new |
| Rejected statement (`MATC`) | `query` error; the same worker answered the next call in 1 ms |
| Runaway query with a 700 ms limit (4 runs) | `timeout` at about 705 ms; the new worker answered after 2.16 to 2.18 s; rows intact |
| Write one row, `restart()` the idle worker, read | 96 ms for all three; the committed row was there |
| Load the page again while a query was running | Ready 2.1 s after navigation; rows intact |
| Second tab on the same origin | The second tab got `locked`: `storage locked: opfs://lockout`. The first tab, loaded again after the second closed, read its rows |
| Production build with `vite preview` | Same rows read; no console errors; no `window.engine` debug hook |
| `PROFILE` through the worker | `plan` filled, `elapsed_ms` present |

To repeat: `npm.cmd run dev`, open `http://localhost:5183`, press "Write a test row", reload. The dev build exposes `window.engine`.

## G2: Cypher support

All of these returned the correct rows in tests:

| Feature | Works |
|---|---|
| `EXISTS { ... }`, nested inside `NOT EXISTS { ... }`, with inner `WHERE` | Yes |
| `all(x IN list WHERE ...)`, also over a pattern comprehension | Yes |
| `COUNT { ... }` and `COLLECT { ... }` subqueries | Yes |
| `CALL { WITH p ... }` subquery | Yes |
| Variable-length `[:HAS_PATH\|NEEDS*1..8]`, `length(path)` | Yes |
| Cycle test with a repeated variable, `(a)-[...*1..8]->(a)` | Yes |
| Uniqueness constraint, list parameters | Yes |
| `MERGE` | Yes, in a throwaway Node probe; no test yet |
| `UNWIND $rows` of maps with `CREATE`; a `null` value stores no property | Yes (`src/core/advisor.ts`) |
| `elementId()`, `labels()`, `keys()`, `properties()` | Yes (Stage 3 tests) |
| One `CREATE` that chains several new nodes after a `MATCH` | Yes (`src/core/advisor.ts`) |
| `EXPLAIN` / `PROFILE` | Yes; `plan` is `null` otherwise |
| `BEGIN` (transactions) | **No**, parse error |
| Two statements in one `execute()` | **No**, use `executeScript` |

## G2: timing

Graph for timing only (`test/helpers/timing-graph.ts`): 30 accounts, 25 factors, 90 paths, a chain that opens one account per round, so all 30 rounds do work. It is **not** the demo persona or a fixture.

| Round query (30 rounds) | Node, 3 runs | Browser worker, 3 runs, with message round trips |
|---|---|---|
| nested `NOT EXISTS {}` | 58 to 63 ms | 63 to 82 ms |
| `all()` + pattern comprehension | 38 to 44 ms | 56 to 72 ms |
| `COUNT {} = 0` | 30 to 33 ms | 40 to 43 ms |
| Fallback: 1 read + JS loop | 5 to 7 ms | not measured |

Limit in the spec: 1000 ms. Loading the 145-statement script into OPFS with `executeScript` took 450 ms in the browser (one run).

Estimate: a single-point-of-failure ranking that re-runs the fixpoint once per item costs about 55 items x rounds x 1 to 2 ms. With 10 rounds that is 0.5 to 1.1 s. Stage 2 should measure it against AC3 (a toggle updates in under 1 s).

## Facts that shape Stage 2 and later

1. **A path with no `NEEDS` is satisfied** in every query form (vacuous truth: "all of nothing" is true). Stage 2 must decide what such a path means, and test it.
2. **Cycle bound.** One account step is two relationships (`HAS_PATH`, `NEEDS`). `*1..8` therefore finds cycles of at most 4 accounts; a 5-account ring needs `*1..10`.
3. **Cycle cost grows fast.** One run in Node on the timing graph, search from every account: bound 8: 16 ms, 12: 36 ms, 16: 91 ms, 20: 326 ms, 24: 1149 ms. A larger bound is not a safe fix. Options for Stage 2: search only unrecoverable accounts, or read the edges once and find strongly connected components in JS.
4. **`executeScript` is not atomic.** It stops at the first error and earlier statements stay applied. It returns `[]` for a comment-only script. With no `BEGIN`, import (FR11) must run the file in a scratch in-memory `RelateDb` first, and only then replace the saved graph. The replace step itself is still not atomic.
5. **Error envelopes are short**: `columns`, `rows`, `stats: {}`, `error`. No `columnTypes`, `elapsed_ms` or `plan`. The inspect drawer must allow for that.
6. The parser rejects nesting deeper than 500 with an ordinary error, not a trap.

## Engine behaviour (browser)

- **Lock release is slow after a busy worker.** Chromium needed about 2 s to free the OPFS handles of a worker terminated during a query. The worker retries a locked store 40 times at 150 ms (6 s). So a real second tab waits about 6 s or more before the `locked` message.
- OPFS storage belongs to the origin. The dev and preview port is fixed at 5183; another port shows an empty database. Port 8765 is taken on the dev machine.
- `relate_bg.wasm` is 7.2 MB (2.65 MB gzip). Check this against AC1 (graph visible within 5 s) on the real host.
- Vite setup used: `?url` import for the `.wasm` file, `worker.format: 'es'`, and `optimizeDeps.exclude` for the package (a precaution; not tested without it).

## Not verified

- Firefox and Safari.
- A real WASM trap. The classification is tested with synthetic errors only (`test/run.test.ts`), and the restart path with a fake worker (`test/client.test.ts`).
- Terminating the worker in the middle of a **write**. Only committed writes and read queries were interrupted.
- Browser storage eviction and `navigator.storage.persist()`.
- Timings on a slower machine or a phone.

## Stage 4 facts (UI, 2026-11-30)

Checked in Node on Relate 1.4.0 and in the browser pane.

- **One statement is atomic.** A runtime error after `CREATE`, or after `MATCH (x) DETACH DELETE x WITH count(*) AS n CREATE ...`, rolls the whole statement back (tested with `1 / 0`). A script is not atomic. So import and reset replace the saved graph with one statement (`src/app/transfer.ts`).
- **`PROFILE` runs the statement**, writes included (`PROFILE CREATE (:E)` created a node). `EXPLAIN` does not run it and returns the same plan shape with `profiled: false`. The inspect drawer offers `PROFILE` only for a read, and `EXPLAIN` for anything that could write.
- Plan shape: `result.plan = { schema: 'relate.plan/v1', profiled, statement, root }`; each operator has `operator`, `details`, `actual` (`rows`, `db_hits`, `total_time_ms`, ...) and `children`.
- A property list must hold one type: `[1, 2.5, true, 'x']` is `InvalidPropertyType`.
- One `CREATE` with 5000 nodes and 4999 relationships took 3.5 s; 500 nodes took 70 ms. A personal graph is far below that.
- `SET a.role = null` removes the property; `UNWIND []` yields no rows, so a "delete then create from a list" needs one statement per shape.
- **The page compiles the WASM once and sends the module to every worker.** A restarted worker therefore makes no network request. The worker is inlined (`?worker&inline`), so it is a `blob:` URL, not a request to the server. `vite preview` serves the 7.2 MB file gzipped (2.65 MB).
- Cytoscape rejects quoted names in `font-family`; strip the quotes from the CSS variable.
- Absolutely positioned hidden text (`.sr-only`) inside a scrolling panel needs a positioned ancestor, or it stretches the page.
