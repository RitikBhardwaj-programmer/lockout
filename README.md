# Lockout

**See which online accounts you would lose with your phone, and how to prevent it. Everything stays in your browser.**

**Live demo:** <https://ritikbhardwaj-programmer.github.io/lockout/> (Chrome or Edge)

**Demo video (1:50):** <https://www.youtube.com/watch?v=ESQSvT2lQW8>

Built for the [Relate by Neo4j Hackathon](https://relate.devpost.com/) (2026).

## Use case

You have many accounts. Each one recovers through other things: an email account, a phone number, an authenticator app, a passkey, printed backup codes, a hardware key or a trusted person. Some recovery paths need two things at once. Some accounts recover only through each other. This structure is invisible until you lose a phone or an email account.

Lockout draws the structure as a graph and answers:

| Question | Where |
| --- | --- |
| Which accounts can I no longer recover after this loss? | Scenario bar: three presets, or tick any item |
| Why is each one locked? | **Why locked** tab: every path and its missing needs |
| Which accounts only wait for each other? | **Lockout cycle** callout and highlight |
| Which one change helps most? | **Fixes** tab: each fix is re-run before it is shown; **Apply this fix** writes it, with Undo |
| Which single item hurts most if lost? | **Weak points** tab |
| In what order do I get my accounts back? | **Break-glass sheet**, printable, with no secrets |

The three presets are **Phone stolen abroad**, **Laptop and phone lost (fire or theft at home)** and **Primary email taken over**. The last one also shows what an attacker can reach from that email.

The demo persona is fictional: 28 accounts and 11 factors. With nothing lost, all 28 are recoverable. With the phone stolen abroad, 19 are locked out, and the primary and backup email form a lockout cycle.

## How it uses Relate

- **Mode:** a persistent **directory** store in the browser, `opfs://lockout` (Relate WASM on the Origin Private File System). Short-lived **in-memory** databases serve as scratch copies.
- **Why this mode:** an account-recovery map is sensitive. The browser build needs no server and no sign-up, the data stays on the device, and edits survive a reload. The scratch databases let the app try fixes and check imports without writing to the saved graph.
- **What the graph models:**

```mermaid
graph LR
  A[Account] -- HAS_PATH --> P[RecoveryPath]
  P -- NEEDS --> F[Factor]
  P -- NEEDS --> B[Account]
```

An account is recoverable if **at least one** path has **all** of its needs met. A need can be another account, so the answer is recursive. Lockout computes the **least fixpoint**: start from nothing, add every account that has an open path, and repeat until a round adds nothing. Two accounts that need only each other therefore stay locked. The exact rules are in [docs/semantics.md](docs/semantics.md).

One round is one Cypher statement ([src/core/model.ts](src/core/model.ts)):

```cypher
MATCH (a:Account)-[:HAS_PATH]->(p:RecoveryPath)
WHERE NOT a.id IN $accounts AND NOT a.id IN $excluded
  AND COUNT { (p)-[:NEEDS]->() } > 0
  AND COUNT { MATCH (p)-[:NEEDS]->(n)
              WHERE NOT coalesce(((n:Factor AND n.id IN $factors)
                              OR (n:Account AND n.id IN $accounts)), false) } = 0
RETURN a.id AS id, min(p.id) AS via
```

### Relate capabilities used

| Capability | How Lockout uses it |
| --- | --- |
| `@relate/relate-wasm` in a dedicated worker | The only database. The page talks to the worker by messages. |
| Durable OPFS store (`RelateDb.open('opfs://lockout')`) | The saved graph. One tab at a time; a second tab gets a clear "locked" message. |
| In-memory databases (`new RelateDb()`) | Scratch copies for the advisor and for import checks. |
| Cypher with `COUNT { }` subqueries and list parameters | The fixpoint rounds and import validation. |
| `UNWIND`, `OPTIONAL MATCH`, `CASE`, `elementId()`, `labels()`, `properties()` | Explanations, graph copy, export and the break-glass sheet. |
| `executeScript` | Loading the seed and imported Cypher files (in a scratch copy first). |
| Atomic single statements | Import and reset replace the saved graph in one statement. |
| `elapsed_ms`, `PROFILE`, `EXPLAIN` | The **Inspect Cypher** drawer. `PROFILE` runs reads; writes get `EXPLAIN` only. |
| `isWasmTrap` | A dead engine instance is detected and the worker is replaced. |

Lockout cycles are found in TypeScript (strongly connected components over the explanation rows), not with a variable-length Cypher path. A bounded path misses longer cycles: `*1..8` covers cycles of at most 4 accounts. Variable-length paths and `EXISTS { }` were checked against Relate in the gate tests ([test/g2-cypher.test.ts](test/g2-cypher.test.ts)), but the app does not run them.

## Setup and run

**Prerequisites**

- [Node.js](https://nodejs.org/) 22.12 or newer 22.x, or 24.x (developed on 24.22.1)
- Git
- A Chromium-based browser (Chrome or Edge)

The same commands work in Windows PowerShell and in a macOS or Linux shell. Development and testing happened on Windows 11; macOS and Linux were not tested by hand. If PowerShell blocks `npm`, type `npm.cmd` instead.

```sh
git clone https://github.com/RitikBhardwaj-programmer/lockout.git
cd lockout
npm ci
npm run dev
```

Open <http://localhost:5183>. The demo persona loads on the first visit. Click **Phone stolen abroad**: the panel shows 19 of 28 accounts locked out.

The port is fixed at 5183, because browser storage belongs to the address: another port shows another, empty database.

**Tests and production build**

```sh
npm test
npm run build
npm run preview
```

`npm test` runs the suite against the real Relate WASM engine in Node. `npm run build` type-checks and writes the static site to `dist/`. `npm run preview` serves that build on port 5183.

## Where the data lives

The persistent store lives in the browser, not in this repository. The repository holds the Cypher that builds it.

| What | Where |
| --- | --- |
| Saved graph | `opfs://lockout`, in your browser's private storage for this site. Relate keeps a directory `relate/lockout/` there and writes JSON records to its write-ahead log. |
| Seed (in this repo) | [seed/persona.cypher](seed/persona.cypher), the fictional demo persona |
| Test graphs (in this repo) | [test/fixtures/](test/fixtures/) |
| Your copy as a file | **Data → Export as Cypher** writes a readable `.cypher` file; **Data → Import** loads it back |

To look inside the store, use **Inspect Cypher** in the app, or export the graph. To start again, use **Data → Reset to the demo persona**.

## Privacy

- There is no backend, no account and no analytics.
- After the page has loaded, the app sends no network requests. Check it in the browser's Network panel.
- There is no field for a password, PIN, code or key, and no password-manager import. **Text that you type into a name is stored and printed on the break-glass sheet**, so never type a secret there.
- Relate is new software. Treat Lockout as a prototype and do not enter sensitive data.

## LLM and API keys

**Lockout uses no LLM and no paid service. No API key is needed, and there is no place to enter one.** The advisor is deterministic: it tries each candidate fix and counts the result in Relate. An optional LLM rewrite of the advice was planned and is not built.

## AI use

Lockout was built with AI coding tools. **Claude Code** (Anthropic) wrote the code, tests and documentation from a written specification and plan that the author approved ([.claude/](.claude/)). A separate Claude Opus reviewer and **OpenAI Codex** (read-only) then reviewed the code, and the findings were fixed. **Google Antigravity** (Gemini) built the takeover fixes, the **Apply this fix** button and the first-path option from a written brief, and Claude Code checked that work against the tests and in the browser. No AI model runs inside the app.

## Third-party tools

| Tool | Version | Licence | Use |
| --- | --- | --- | --- |
| [@relate/relate-wasm](https://github.com/relatedb/relate) | 1.4.0 | Apache-2.0 | Graph database (shipped) |
| [Cytoscape.js](https://js.cytoscape.org/) | 3.35.0 | MIT | Graph drawing (shipped) |
| [Vite](https://vite.dev/) | 8.4.0 | MIT | Dev server and build |
| [TypeScript](https://www.typescriptlang.org/) | 7.0.2 | Apache-2.0 | Language and type check |
| [Vitest](https://vitest.dev/) | 5.1.2 | MIT | Tests |

Licence notices for the shipped libraries are in [public/THIRD-PARTY-NOTICES.txt](public/THIRD-PARTY-NOTICES.txt), which the build copies into the site.

## Known limits

- Firefox and Safari are untested.
- Stopping the database worker in the middle of a **write** is not verified to be safe. Only committed writes and read queries were interrupted in checks. Export your graph if it matters.
- A real WASM trap was never reproduced; the restart path is tested with simulated errors.
- Browser storage eviction is not handled. Export is the backup.
- Names, kinds and places are printed on the break-glass sheet as typed.
- For a takeover, the advisor proposes removing (`remove_path`) or security-key hardening (`harden_path`) an attacker-usable path when safe under no loss (cutting the persona email takeover from 14 locked accounts to 11), checking only no-loss and the active scenario rather than every other loss combination.
- **Undo** after **Apply this fix** restores the graph from before the fix, so it also reverts any edit made in between.
- Imports are limited to 2 MB, 5,000 nodes and 20,000 relationships.
- Timings in `docs/` come from one Windows 11 machine, not from a phone or a slow computer.

## Layout

```
src/core/     recovery fixpoint, cycles, scenarios, weak points, advisor, break-glass
src/engine/   Relate worker, client, timeouts and restart
src/app/      graph loading, layout, editing, import and export
src/ui/       screen, graph view, panels, inspect drawer, editor, print sheet
seed/         demo persona
test/         tests against real Relate WASM, fixtures and a plain JS oracle
docs/         semantics, Relate notes, submission text, video script
```

## Licence

[MIT](LICENSE)
