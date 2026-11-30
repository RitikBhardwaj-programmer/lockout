# Lockout semantics

These rules define what the app calls recoverable (Stage 2), and how the advisor and the break-glass sheet use them (Stage 3). The fixtures in `test/fixtures/` are hand-checked against them.

## Graph
`(:Account)-[:HAS_PATH]->(:RecoveryPath)-[:NEEDS]->(:Factor|:Account)`

- `Factor` properties: `id`, `name`, `kind`, `location`, and optional `role` (`phone`, `laptop` for devices).
- `Account` properties: `id`, `name`, and optional `role` (`primary_email`).
- A need is matched by **label and id**. A factor and an account may share an id; they are different things. A need that points at any other kind of node is never met. A need on a node without an `id` is never met either (the check treats null as "not met").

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

## Advisor (FR7, `src/core/advisor.ts`)
- A candidate fix either adds **one** new recovery path to **one** locked, non-excluded account (not lost, taken over or in the reach), or—only when `takeoverReach` is non-empty—closes an attacker-usable path (`remove_path` or `harden_path`).
- Six kinds, listed from cheapest:

| Kind | Change | New factor location |
|---|---|---|
| `remove_path` | delete `HAS_PATH` to an attacker-usable path | none |
| `backup_codes` | add path needing new backup codes | `second_place` |
| `trusted_contact` | add path needing a trusted person | `person` |
| `second_email` | add path needing a new email account, which recovers through its own new backup codes | `second_place` |
| `hardware_key` | add path needing a spare hardware key | `carried` |
| `harden_path` | add a new spare hardware key as a `NEEDS` edge on an attacker-usable path | `carried` |

- `remove_path` and `harden_path` candidates are generated only when `base.takeoverReach.length > 0`. Candidate paths are every `RecoveryPath` belonging to an account in `base.takeoverReach` (not a `takenOver` account) that has at least one need and whose needs are all `Account` nodes in `takenOver ∪ takeoverReach`.
- **Guard for `remove_path`:** with the `HAS_PATH` edge removed in scratch, also run `runScenario(scratch, {})`. Reject the removal if any account is locked under no loss that was not already locked in `runScenario(saved, {})`. Only no-loss and the active scenario are checked (not other factor-loss combinations).
- Every candidate is scored by `runScenario` in Relate on a graph that holds the fix. Only fixes that lower the locked count are listed. The count covers the user's own accounts, not a fix's new email account.
- Order: fewest locked after, then the cheaper kind (`remove_path` first because it costs nothing, `harden_path` last), then the account that more paths need, then id (and path id). At most 3.
- A fix whose won-back accounts are all won back by a listed fix is not listed. A fix with exactly the same set appears under `alternatives`.
- **The saved graph is never written to.** The advisor reads it and copies labels, ids, roles, locations and the two relationship types into a scratch database: a second in-memory `RelateDb` that must be empty. Fix nodes and path edits happen only there. The copy must give the same locked set as the saved graph, or the advisor stops with an error.
- `unfixable` lists locked accounts in `excluded` (lost, taken over, or in `takeoverReach`) that do not appear in `regained` of any valid scored candidate (listed or not). For the persona email takeover, only `mail` (taken over), `streaming`, and `travel` (whose sole path needs `mail`) remain unfixable.
- When a scenario removes every factor by id, the fixes' new factors are not in that list, so the advisor still proposes them. When the scenario also loses every fix location, it answers with no fixes.

## Apply this fix (`applyFix` in `src/app/edit.ts`)
- Only this button writes an advisor fix into the saved graph. A dialog first lists exactly what changes (`describeFixChanges`).
- Added-path kinds create a new factor and a new path on the target. `second_email` also creates the account "Planned: second email" with its own path through new backup codes. `harden_path` adds a new security key as a need of the existing path and keeps its other needs. `remove_path` deletes that path only; no account or factor is deleted.
- Every created account and factor name starts with "Planned: ", so the break-glass sheet never shows a planned item as one the user already has.
- Before the write, the app exports the graph to memory. **Undo** (15 s) replaces the graph with that export through the import route. Undo therefore also reverts any edit made after Apply.
- A new account can get its first recovery path in the same form ("Recovers with", optional): ticked items form one path (AND), saved together with the account.

## Break-glass sheet (FR8, `src/core/breakglass.ts`)
- One step per recoverable account, ordered by fixpoint round and then id. Each step uses the path in `via`, so an account named as a method always has an earlier step.
- The line format is `1. Mail via Printed codes (home)`, with ` + ` between the needs of one path.
- It reads only `id`, `name`, `kind` and `location`, and never returns a whole node. No other property can reach the sheet. A secret typed into one of those four would be printed, so the Stage 4 editor must not invite one.
- Accounts that cannot be recovered are listed by name with the reason.
- It takes a `runScenario` result. If the graph changed since, so that no path is open, it throws.

## Demo persona (`seed/persona.cypher`)
28 fictional accounts and 11 factors. With no loss all are recoverable in 3 rounds.

| Preset | Locked | Lockout cycles | Top fixes (locked after) |
|---|---|---|---|
| Phone stolen abroad | 19 | `mail` and `mail_backup` | primary email (8), bank (16), government locker (18) |
| Laptop and phone lost | 25 | the one above, and `cloud` and `vault` | primary email (13), bank (22), cloud drive (22) |
| Primary email taken over | 14 (reach: 10) | none | backup email (11), social network (12), mobile carrier (13) |

## Measured (Stage 3, Node 24.22.1, 3 runs, `test/stage3-timing.test.ts`)
To print the numbers: `npx.cmd vitest run test/stage3-timing.test.ts --disableConsoleIntercept --silent=false`

Demo persona:

| Scenario | `runScenario` | `advise` | Candidates | Statements in `advise` | `rankSpof` |
|---|---|---|---|---|---|
| No loss | 7 to 8 ms | 6 to 9 ms | 0 | 7 | 65 to 93 ms |
| Phone stolen abroad | 6 ms | 500 to 547 ms | 76 | 715 | 29 to 30 ms |
| Laptop and phone lost | 5 ms | 640 to 656 ms | 100 | 845 | 11 ms |
| Email taken over | 6 ms | 488 to 540 ms | 32 | 499 | 35 ms |

(Two sets of 3 runs.) On the 30-round timing graph with every account locked, `advise` took 3.3 to 4.3 s (120 candidates, 6 single runs). The email takeover row was measured again after `remove_path` and `harden_path` were added (2026-11-30, two sets of 3 runs; it was 124 to 128 ms with 12 candidates before). While other heavy work ran on the same machine, the same run took up to 1.4 s, and "Phone stolen abroad" up to 1.4 s.

Estimate, not measured: in the browser each statement adds a worker round trip of about 0.2 to 0.7 ms (from the Stage 1 timings), so advice for the two device-loss presets would take about 0.6 to 1.3 s. Stage 4 shows the scenario result first and runs the weak points and the advisor after it. The worker protocol now has scratch in-memory databases (`scratch_open`, `scratch_execute`, `scratch_script`, `scratch_close`; no scratch call can reach `opfs://lockout`).

Measured in the browser (Stage 4, production build, headless Chrome, fresh profile, 3 runs each): `runScenario` result on screen in 11 to 47 ms; the advisor finished 0.66 to 1.1 s after the click for "Phone stolen abroad" and 1.0 to 1.5 s for "Laptop and phone lost" (a little above the Node estimate; the result never waits for it).

## Measured (Stage 2, Node, 3 runs, `test/stage2-timing.test.ts`)
On the G2 timing graph (30 accounts, 30 productive rounds, a worst case):
- `runScenario`, 30 rounds plus explanations and cycles: 72 to 74 ms. AC3 limit: 1000 ms.
- `rankSpof`: 1462 to 1536 ms (54 items, one fixpoint each).

The demo persona needs at most 3 rounds, and its measured `rankSpof` times are in the Stage 3 table above (the Stage 2 estimate was 0.3 s). Stage 4 should show the scenario result first and fill the SPOF ranking after it, so a toggle never waits for SPOF.

## How the rules are tested
- Hand-checked fixtures: `test/fixtures/core.cypher` (13 cases, 5 loss sets, takeover) and `presets.cypher` (3 presets); expectations in `expected.ts`.
- A plain JS oracle (`test/helpers/oracle.ts`) with two algorithms: simultaneous rounds, and Knaster-Tarski (the intersection of all closed sets) on 60 seeded random graphs.
- SPOF against brute force on the fixture and on the random graphs.
- Mutation check (manual, 2026-11-30): letting an empty path open failed 68 tests; matching needs by id without the label failed 11.
- Stage 3: the advisor on a hand-worked fixture (`advisor.cypher`, expectations in `advisor-expected.ts`, written before the code) and on the persona (`persona-expected.ts`). The oracle re-works each persona and random-graph fix with the path added in JS, and brute force over 30 random graphs checks that no single added path beats the first fix. Break-glass: expected lines, round order, and sentinel secrets on every node and relationship.
- Stage 3 mutation check (manual, 2026-11-30): 10 faults put into the advisor and the sheet. 9 failed tests at once. Dropping needs on unknown labels in the copy passed, so that test was strengthened, and it then failed.

## Import and editor rules (review fixes, 2026-11-30)
- An import is accepted only if it is a Lockout graph:
  - every node has exactly one of the labels `Account`, `Factor`, `RecoveryPath`;
  - relationships are only `HAS_PATH` (account to path) and `NEEDS` (path to factor or account), with no properties;
  - each path belongs to exactly one account;
  - the only properties are text: `id`, `name`, `role` (account); `id`, `name`, `kind`, `location`, `role` (factor); `id` (path).
- Anything else is refused with the reason, and the saved graph stays unchanged.
- Size caps: 5,000 nodes and 20,000 relationships. Measured at the caps (Node, 3 runs, `test/import-timing.test.ts`): prepare 1.1 s, replace 4.5 to 4.7 s, against the 30 s timeout. An outside review on a slower laptop measured replace 7.5 s alone and 11 s while other test files ran in parallel. So the timing tests now run one file at a time, after the other tests (`vite.config.ts`), and the test limit is 15 s, half the timeout. The caps keep the replace away from the timeout, which would end the worker in the middle of a write (not verified safe).
- The path editor refuses to save a path with a need the form cannot show (a need on its own account, or on another kind of node). Saving would drop that need and open the path. The user deletes the path and adds a new one.
- The persona loads only on a browser's first start (`localStorage` key `lockout.seeded`). A graph the user emptied stays empty after a reload and shows the "Load demo persona" button.
