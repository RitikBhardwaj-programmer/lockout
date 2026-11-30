# Lockout semantics (Stage 2)

These rules define what the app calls recoverable. The fixtures in `test/fixtures/` are hand-checked against them.

## Graph
`(:Account)-[:HAS_PATH]->(:RecoveryPath)-[:NEEDS]->(:Factor|:Account)`

- `Factor` properties: `id`, `name`, `kind`, `location`, and optional `role` (`phone`, `laptop` for devices).
- `Account` properties: `id`, `name`, and optional `role` (`primary_email`).
- A need is matched by **label and id**. A factor and an account may share an id; they are different things. A need that points at any other kind of node is never met.

## Recoverable (FR2)
- An account is recoverable if **at least one** of its paths has **all** of its needs met (OR across paths, AND inside a path).
- A factor need is met if the factor is not lost. An account need is met if that account is recoverable.
- The recoverable set is the **least fixpoint**: start from nothing, add every account with a met path, repeat until a round adds nothing. Two accounts that need only each other therefore stay unrecoverable. (A "greatest fixpoint", which starts from everything, would wrongly call them safe.)
- Round 1 holds accounts met by factors alone. Round *k* holds accounts met by factors and accounts from rounds before *k*. All accounts in one round are added together.
- `via` is the smallest satisfied path id in the account's round.
- **A path with no needs never opens.** It is a data gap, and the app reports it as "no requirements set". Treating it as open would show false safety.
- An account with no path is "no recovery set up".
- A lost or taken-over account is never added, whatever its paths say.

## Lockout cycles (FR4)
- Draw an edge A → B between unrecoverable, not-excluded accounts when A has a path whose missing needs are **only** unrecoverable, not-excluded accounts, and B is one of them.
- A lockout cycle is a strongly connected group of 2 or more accounts in this graph, or one account with an edge to itself.
- Meaning: these accounts are blocked only by each other. A cycle whose path also misses a lost factor is not a lockout cycle; the factor is the real block.

## Scenarios (FR5)
- A scenario loses factors by id, by `location`, or by device `role`, and can mark accounts lost.
- "Phone stolen abroad": role `phone`, locations `phone` (things stored on it) and `home` (out of reach).
- "Laptop and phone lost": roles `phone` and `laptop`, locations `phone`, `laptop` and `home`.
- "Primary email taken over": the account with role `primary_email` is taken. **Takeover reach** is the same least fixpoint, started with only that account and no factors. The user then loses the taken account and every account in the reach.

## Single points of failure (FR6)
- For each available factor and each recoverable account, lose only that item and recount.
- Impact = the number of **other** accounts that stop being recoverable. Items with impact 0 are not listed.
- Order: impact (high first), factors before accounts, then id.

## Measured (Stage 2, Node, 3 runs, `test/stage2-timing.test.ts`)
On the G2 timing graph (30 accounts, 30 productive rounds, a worst case):
- `runScenario`, 30 rounds plus explanations and cycles: 72 to 74 ms. AC3 limit: 1000 ms.
- `rankSpof`: 1462 to 1536 ms (54 items, one fixpoint each).

Estimate: the demo persona needs about 5 rounds, so `rankSpof` there costs about 55 x 5 x 1 ms = 0.3 s, plus a browser round trip per query. Stage 4 should show the scenario result first and fill the SPOF ranking after it, so a toggle never waits for SPOF.

## How the rules are tested
- Hand-checked fixtures: `test/fixtures/core.cypher` (13 cases, 5 loss sets, takeover) and `presets.cypher` (3 presets); expectations in `expected.ts`.
- A plain JS oracle (`test/helpers/oracle.ts`) with two algorithms: simultaneous rounds, and Knaster-Tarski (the intersection of all closed sets) on 60 seeded random graphs.
- SPOF against brute force on the fixture and on the random graphs.
- Mutation check (manual, 2026-11-30): letting an empty path open failed 68 tests; matching needs by id without the label failed 11.
