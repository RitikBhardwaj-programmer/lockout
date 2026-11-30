# Spec: Lockout (Relate by Neo4j Hackathon 2026)

Status: draft, 2026-11-29. Not approved yet.
Deadline: 2026-12-11 18:00 PST = 2026-12-12 07:30 IST (relate.devpost.com/rules, Section 1).

## Problem
A person has 20+ online accounts. Each one recovers through other things: an email account, a phone number, a device, an authenticator app, a passkey, printed backup codes, a hardware key, or a trusted person. Some recovery paths need two things at once (AND). Others have alternatives (OR). Some accounts recover only through each other (a cycle). Nobody can see this structure, so people learn about it only after they lose a phone or an email account.

Lockout shows the structure as a graph, simulates a loss, and gives a verified fix plan and a printable recovery order. All data stays in the browser tab.

## Users
- Primary: any person who manages their own accounts (judges included).
- Secondary: a person who prepares access for family (trusted contacts, legacy).

## Functional requirements
FR1. **Model.** Accounts, factors and recovery paths form a graph:
- `(:Account)-[:HAS_PATH]->(:RecoveryPath)-[:NEEDS]->(:Factor|:Account)`.
- An account is recoverable if at least one of its paths has **all** its needs available (OR across paths, AND inside a path).
- A need can be another account, so recoverability is recursive.
- Factor kinds: device, phone number, authenticator, passkey, hardware key, backup codes (with a location), trusted person, memorised password.
FR2. **Recoverability.** Compute the set of recoverable accounts by a fixpoint (repeat until nothing changes). Each round is a Cypher query in Relate. Record the round in which each account becomes recoverable.
FR3. **Explanations.** For every unrecoverable account, show each path and the needs that are missing.
FR4. **Cycles.** Find groups of unrecoverable accounts that need only each other (lockout cycles) and highlight them.
FR5. **Scenarios.** Three one-click presets plus manual toggles of any factor:
- "Phone stolen abroad": the phone, its SIM and its authenticator are lost; printed codes at home are out of reach.
- "Laptop and phone lost (fire or theft at home)": both devices and everything stored at home are lost.
- "Primary email taken over": an attacker controls that email. Show **takeover reach**, which is the accounts whose path the attacker can satisfy. This is the same fixpoint, started from the attacker's factors.
FR6. **Single points of failure.** Rank every factor and account by impact: how many accounts become unrecoverable if only that one item is lost.
FR7. **Deterministic advisor (default, no key).** Propose the top 3 fixes, such as adding backup codes in a second place, a hardware key, a second email, or a trusted contact. Re-run the fixpoint for each fix. Show only fixes that lower the lockout count, with before → after numbers.
FR8. **Break-glass sheet.** A printable page with the recovery order taken from FR2's rounds, for example "1. Gmail via printed codes (desk drawer) → 2. Apple ID via Gmail". It never contains a password, code value or secret. It holds only names, methods and locations.
FR9. **Inspect drawer.** A collapsible panel that shows each Cypher statement the app ran, its `elapsed_ms`, and on request the `PROFILE` plan.
FR10. **Optional LLM.** With the user's own key, typed into the page and kept only in memory, an LLM rewrites the advisor's verified fixes as a step-by-step plan. The LLM never changes the graph and never decides recoverability.
FR11. **Persistence and portability.** Edits survive a reload. The user can reset to the demo persona and export or import the graph as a Cypher script file.
FR12. **Build your own.** A form to add or edit accounts, paths and factors. There is no password-manager import, and no field takes a password or code value.

## Constraints
- Relate is the only database. It runs in the browser through `@relate/relate-wasm` (npm 1.4.0, checked 2026-11-29). There is no backend.
- No network calls except loading the app's own files, and the LLM call only if the user turns it on.
- Data is synthetic: the demo persona is fictional.
- Hackathon rules: a public GitHub repo with the topic `relate`, setup instructions, a demo video of 2 minutes or less, a statement of the Relate capabilities, third-party tools and AI tools used, and a statement of the LLM provider, model and where a judge enters a key.
- Solo build, and finished before the deadline.

## Technical facts the design must respect (from Relate docs: `client-wasm.md`, `docs/api/wasm/spec.md`)
- `execute()` returns a JSON string; always parse it. Engine errors come back in `result.error` and do not throw.
- OPFS persistence works only in a dedicated Web Worker, so the engine runs in one worker with one `RelateDb` instance.
- The browser build has no statement timeout. Bound a statement by terminating the worker.
- A Rust panic or stack overflow kills the instance. Detect it with `isWasmTrap`, then restart the worker and reload from OPFS.
- There is no file import API in WASM. Load and export with Cypher scripts (`executeScript`).
- `result.plan` is filled only for `EXPLAIN`/`PROFILE`.

## Edge cases
- Account with no recovery path → always unrecoverable, labelled "no recovery set up".
- A scenario that removes every factor → every account is unrecoverable, and the advisor still answers.
- Self-loop or cycle in the data → the fixpoint still ends, because it stops when a round adds nothing.
- Empty graph → an empty state with a "Load demo persona" button.
- Invalid import file → error message, and the current graph is kept.
- Engine error or worker trap → visible message, automatic restart, and no lost edits.

## Acceptance criteria
- AC1. A fresh browser opens the hosted page and sees the demo persona graph (24 or more accounts) within 5 s, with no install.
- AC2. With no loss, all demo accounts are recoverable. A hand-checked test fixture of 10 or more cases (AND, OR, recursive, cycle, no-path) gives the expected recoverable set.
- AC3. Each of the 3 presets gives a different lockout set that matches the fixture expectations. Toggling one factor updates the result in under 1 s.
- AC4. Every unrecoverable account shows its missing needs per path. Every lockout cycle is highlighted.
- AC5. The single-point-of-failure ranking matches brute force (remove one item, recount) on the fixture.
- AC6. With no API key, the advisor shows up to 3 fixes, and each one's before → after count is re-computed by Relate.
- AC7. The break-glass sheet prints in a clean layout. A test confirms it contains no field marked secret and follows FR2's order.
- AC8. The inspect drawer shows the live Cypher, `elapsed_ms` and a `PROFILE` plan.
- AC9. Edits survive a reload. Reset restores the persona. An export followed by an import gives the same counts.
- AC10. The browser network panel shows no requests after load when the LLM is off.
- AC11. An injected engine error and a forced worker restart both recover without losing saved edits.
- AC12. The repo is public, carries the topic `relate`, and has an MIT or Apache-2.0 licence. Its README holds the hosted link, local run steps, storage mode and path (`opfs://lockout`, JSON codec, seed `seed/persona.cypher`), an AI-use statement, and the LLM provider, model and key field.
- AC13. A demo video of 2 minutes or less shows the "phone stolen" cascade, the cycle, the advisor's verified fix, the inspect drawer and the empty network panel.

## Out of scope
Real password-manager import, accounts of other people, mobile app, server sync, Neo4j Aura push, multi-user.

## Day-1 gates (before the full build)
- G1. In a Vite app, `@relate/relate-wasm` runs in a dedicated worker, opens `opfs://lockout`, and keeps data after a reload.
- G2. Relate WASM supports the queries the fixpoint needs (`EXISTS {}` / `ALL()` subqueries or an equivalent, variable-length paths for cycles), and 30 rounds on the persona take under 1 s.
If G2 fails: compute each round with simpler one-hop Cypher queries, with a loop in JS. Relate still holds and queries the graph.

## Open questions
- Q1. Where to host: GitHub Pages (Recommended: free, fits "judges can run it") or a Student Pack host.
- Q2. LLM provider for FR10 (a default model the judge can swap).
