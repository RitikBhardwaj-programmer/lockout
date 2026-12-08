# Devpost submission text

Paste each section into the matching Devpost field. The author submits; check every line first.
Figures come from [semantics.md](semantics.md) or the tests. Fill the three links before you paste.

## Title

Lockout

## Tagline

See which accounts you would lose with your phone, and fix it before it happens. A Relate graph that never leaves your browser.

## Links

- Live demo: <https://ritikbhardwaj-programmer.github.io/lockout/>
- Repository (topic `relate`): <https://github.com/RitikBhardwaj-programmer/lockout>
- Video: <https://www.youtube.com/watch?v=ESQSvT2lQW8>

## Inspiration

Your accounts recover through each other. The bank sends a code to your phone. The shop resets through your email. The email resets through a backup email, which resets through the first one. Each link looks sensible on its own. Nobody sees the whole structure until a phone is stolen or an email account is taken over.

That structure is a graph, and the question "what can I still get back?" is a question about its relationships.

## What it does

Lockout holds your accounts, your recovery factors and the recovery paths between them as a graph in the browser.

- **Simulate a loss.** Three presets (phone stolen abroad; laptop and phone lost at home; primary email taken over) or any item you tick. The fictional demo persona has 28 accounts and 11 factors. With nothing lost, all 28 recover in 3 rounds. With the phone stolen abroad, 19 are locked out.
- **Explain it.** Every locked account lists each path and exactly which need is missing.
- **Find lockout cycles.** Accounts that only wait for each other are highlighted, such as the primary and the backup email.
- **Show takeover reach.** With only the primary email, an attacker reaches 10 more accounts.
- **Advise.** The advisor adds one candidate recovery path at a time on a scratch copy—or, during a takeover, removes or security-key hardens an attacker-usable path—and re-runs recovery, taking the stolen phone from 19 locked accounts to 8 and the primary email takeover from 14 to 11.
- **Apply a fix.** One button writes the fix into your graph after a dialog that says exactly what changes. New items are named "Planned: …", and an **Undo** button restores the graph for 15 seconds.
- **Rank weak points.** Which single item takes the most accounts with it.
- **Print a break-glass sheet.** The order in which to get accounts back. It holds names, methods and places, never a password or a code.
- **Build your own graph**, export it as a Cypher file and import it again. A new account can get its first recovery path in the same form.

There is no backend, no sign-up, no API key and no LLM.

**Who it is for:** anyone with more than a handful of accounts, and anyone preparing access for family.

## How we built it with Relate

**The model**

```cypher
(:Account)-[:HAS_PATH]->(:RecoveryPath)-[:NEEDS]->(:Factor|:Account)
```

The `RecoveryPath` node is what makes the logic fit a graph: an account needs **any** of its paths (OR), and a path needs **all** of its `NEEDS` (AND). Because a need can be another account, recovery is recursive.

**The core query.** Recovery is a least fixpoint. Each round is one Cypher statement that uses `COUNT { }` subqueries: "which accounts not yet recovered have a non-empty path with zero unmet needs?" Rounds repeat until one returns nothing. Starting from nothing is the point: two accounts that need only each other stay locked, where an approach that starts from "everything is fine" would call them safe. The same query, started from only the taken email, gives the attacker's reach.

**Relate in the browser**

- `@relate/relate-wasm` 1.4.0 runs in a dedicated worker and saves to `opfs://lockout`.
- A second, in-memory `RelateDb` is a scratch copy. The advisor writes fix nodes only there, and imports are checked there first. The saved graph changes only when you edit it, press **Apply this fix** or use the **Data** menu.
- Import and reset replace the saved graph with a single statement, so a failed replace leaves the graph as it was.
- The **Inspect Cypher** drawer shows every statement the app ran with `elapsed_ms`, and a `PROFILE` plan for a read.
- Relate's browser build has no statement timeout, so the client ends a slow worker, starts a new one and reopens the saved graph.

**Everything else:** TypeScript, Vite, Cytoscape.js for drawing, Vitest. No UI framework.

**AI tools:** Claude Code wrote the code, tests and documentation from a spec and plan that I approved. A separate Claude Opus reviewer and OpenAI Codex (read-only) reviewed the code, and the findings were fixed. Google Antigravity (Gemini) built the takeover fixes, the **Apply this fix** button and the first-path option from a written brief, and Claude Code checked that work against the tests and in the browser. No AI model runs inside the app.

## How we know the answers are right

A wrong recovery rule still looks plausible, so the rules were pinned down first.

- Hand-checked fixtures: 13 cases, 5 loss sets and a takeover, plus the three presets.
- A separate plain JavaScript oracle with two algorithms (simultaneous rounds, and Knaster-Tarski on 60 seeded random graphs).
- The weak-point ranking is checked against brute force.
- Over 30 random graphs, brute force tried each added-path kind on every account and, during a takeover, removing or hardening every path. It found none that beats the advisor's first fix.
- Mutation checks: letting an empty path open failed 68 tests; matching needs by id without the label failed 11.
- 308 tests in all. The database tests run against real Relate WASM in Node.

Measured in headless Chrome on one Windows 11 machine (production build, fresh profile, 3 runs): the scenario result appears in 11 to 47 ms, and the advisor finishes 0.66 to 1.1 s after the click for the stolen phone. In Node, that advisor run scores 76 candidates with 715 statements.

## Challenges we ran into

- **Empty paths.** In Cypher, "no unmet need" is true for a path with no needs. A half-entered path would have shown false safety, so a path with no needs never opens.
- **Unknown is not met.** A need without an `id` gives `null`, and `NOT null` would slip past the "nothing missing" count. `coalesce(..., false)` closes that.
- **Cycles.** A bounded variable-length path misses long cycles (`*1..8` covers at most 4 accounts). Lockout reads the explanation rows from Relate and finds strongly connected groups in TypeScript.
- **No transactions in the browser build.** `executeScript` is not atomic, so import runs the file in a scratch database, validates it, and then replaces the saved graph with one statement.
- **`PROFILE` runs the statement**, writes included. The inspect drawer offers `PROFILE` only for reads and `EXPLAIN` otherwise.
- **One tab holds the store.** A second tab waits, then explains that the graph is open elsewhere.
- **Review found real gaps:** a path with a need the editor could not show, imports with unexpected shapes or sizes, and needs on nodes without ids. All are fixed and tested.

## Accomplishments we are proud of

The answers are checkable: the recovery results come from Cypher statements you can open and profile, and every suggested fix was re-run in the database before it was shown.

## What we learned

Putting the path in the graph as its own node turned AND/OR recovery logic into one small, readable Cypher statement. An in-memory database is a cheap and safe "what if" sandbox.

## What is next

- Testing on Firefox, Safari and phones.
- An optional LLM that rewrites the verified fixes as a step-by-step plan, with the user's own key. It would never change the graph or decide what is recoverable.
- Family hand-over: a guided sheet for a trusted person.

## Built with

relate, webassembly, opfs, cypher, typescript, vite, vitest, cytoscape.js

## Try it

1. Open the live demo in Chrome or Edge. The demo persona loads by itself.
2. Click **Phone stolen abroad**. Open **Why locked**, **Fixes** and **Weak points**.
3. Click the **Lockout cycle** label to zoom to it.
4. Click **Primary email taken over** and open **Fixes**. Press **Apply this fix** on the first card (14 → 11), then **Undo**.
5. Open **Inspect Cypher**, choose **Saved graph**, open a statement and press **Show PROFILE plan**.
6. Open **Break-glass sheet**.

To run it locally, follow the README: `npm ci`, `npm run dev`, then <http://localhost:5183>. No key is needed.

---

## Judging map (for the author; do not paste)

| Criterion (points) | Where the submission shows it | Known limit |
| --- | --- | --- |
| Relate and connected context (30) | "How we built it with Relate": path nodes, recursive fixpoint in Cypher, attacker reach, scratch databases, PROFILE drawer; "Try it" for judges | Cycle search runs in TypeScript, not Cypher (stated in "Challenges") |
| Functionality and completeness (25) | "What it does"; every listed feature is in the app; 308 tests | Tested in Chromium only; Undo also reverts edits made after Apply; the optional LLM is not built |
| Usefulness (20) | "Inspiration", "Who it is for", break-glass sheet | The user types the graph in by hand; no import from a password manager, on purpose |
| Documentation and reproducibility (15) | README (use case, mode and why, run steps, data location, limits), semantics.md, seed file | macOS and Linux were not tested by hand |
| Creativity (10) | Account recovery as a least-fixpoint graph problem; lockout cycles; verified fixes; nothing leaves the device | |
