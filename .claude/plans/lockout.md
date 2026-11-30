# Plan: Lockout build

Spec: `.claude/specs/lockout.md` (approved by the user 2026-11-29). The ACs there define done.
Deadline: 2026-12-12 07:30 IST. Target finish: 2026-12-10, leaving a buffer day.

## Goal
A static browser app in which Relate WASM holds the account-recovery graph and answers every question with Cypher. It runs fully offline, has a no-key advisor, a break-glass sheet, and is hosted so judges only open a link.

## Stack and new dependencies (need approval, part of this plan)
- `vite`, `typescript`, `vitest` (dev). Vanilla TypeScript, no UI framework.
- `@relate/relate-wasm` 1.4.0 (the product; Apache-2.0).
- `cytoscape` (MIT) for drawing the graph. Rejected: hand-written SVG layout, because it costs too many hours.
- No backend. Hosting: GitHub Pages (Q1 Recommended). Deploying needs a push, so I will ask first.

## Files
- `src/engine/worker.ts`: one `RelateDb` per tab inside a dedicated worker. It opens `opfs://lockout`, runs a message loop (request id → envelope), checks `result.error`, and detects a dead instance with `isWasmTrap`.
- `src/engine/client.ts`: page-side wrapper. It sends one request at a time, sets a timeout per call (terminate and restart the worker), and logs every call to the inspect drawer.
- `src/core/model.ts`: the schema (labels, relationship types, factor kinds) and Cypher query text.
- `src/core/recover.ts`: the AND/OR fixpoint. Each round is a Cypher query; rounds repeat until nothing changes. Output: the recoverable set, the round per account, and the missing needs per path.
- `src/core/cycles.ts`, `src/core/spof.ts`, `src/core/scenarios.ts`, `src/core/advisor.ts`, `src/core/breakglass.ts`.
- `src/ui/*`: graph view, scenario bar, explanations panel, inspect drawer, editor form, import/export, print sheet, optional LLM panel.
- `seed/persona.cypher` (demo persona, 24 or more accounts) and `test/fixtures/*.cypher` (hand-checked cases).
- `test/*.test.ts`: vitest tests against **real** Relate WASM in Node. Per the docs, Node reads the `.wasm` bytes and passes them to `init()`.
- `README.md`, `LICENSE` (MIT), `docs/devpost.md`, `docs/video-script.md`.

## Stages (each ends with tests green and a commit)
0. **Repo setup.** `git init` and an empty Vite + TypeScript + vitest scaffold. Commit.
1. **Gates G1 and G2 (stop if one fails).**
   - G1: worker + OPFS keeps data after a reload, checked in the browser pane.
   - G2: test which Cypher the fixpoint can use (`EXISTS {}`, `ALL()`, `COUNT {}`, variable-length paths), and time 30 rounds on the persona.
   - Write the findings into `docs/relate-notes.md`.
   - If G2 fails, use the fallback in the spec (one-hop queries with a JS loop).
2. **Core semantics.**
   - Write the fixtures first: AND, OR, recursive, cycle, no-path, and everything lost.
   - Then write recover, cycles, spof and scenarios until the fixture tests pass. Brute-force checks cover SPOF (AC5).
   - Covers AC2, AC3 (logic), AC4 (logic), AC5.
3. **Advisor and break-glass.** Candidate fixes are applied in a scratch copy; every fix is re-scored through Relate (AC6). The break-glass order comes from the fixpoint rounds, and a test checks that no secret field is present (AC7, logic).
4. **UI.** Graph view, presets, explanations, cycle highlight, inspect drawer with `PROFILE` (AC8), editor, export/import round trip (AC9), print CSS, empty and error states (AC11). Check it in the browser pane, including that the network panel stays empty (AC10).
5. **Optional LLM (FR10).** The key is kept in memory only. It rewrites the advisor's verified fixes and never changes the graph. Provider is open (Q2). A browser call to the Anthropic API needs the header `anthropic-dangerous-direct-browser-access: true`.
6. **Ship.**
   - README with the hosted link, run steps, storage mode/path and AI-use statement (AC12).
   - Ask before creating the GitHub repo, pushing, enabling Pages and adding the `relate` topic.
   - Video script and Devpost text (AC13). The user records the video and submits.

## Risks
- The fixpoint looks right but is wrong (silent failure). Mitigation: fixtures hand-checked first, brute-force cross-checks, and an independent review.
- OPFS works only in the worker; a second open tab hits `storage locked`. Show a clear message.
- WASM has no statement timeout, so a runaway variable-length query freezes the worker. Use bounded hops (`*1..8`) and the client timeout.
- Time pressure: Kiroween (Dec 5), HackOdisha (Dec 11–13) and Codegeist overlap. Cut first: the LLM stage, then editor polish.

## Verification
- `npm.cmd test` (vitest, real Relate) for each stage. `npm.cmd run build` and the TypeScript check.
- Manual run in the browser pane for AC1, AC3 (timing), AC8–AC11.
- At the end, go through AC1–AC13 one by one.

## Routing card
| Phase | Agent | Model | Effort | Why |
|---|---|---|---|---|
| Fixpoint semantics + fixtures (Stage 2 test design) | main session | opus | high | a wrong recoverability rule looks right: silent failure |
| Stages 0–1 gates, 2 implementation, 3–4 build | new session from this plan | sonnet | medium | clear plan, failures are loud (tests, browser) |
| UI click-through check (Stage 4) | Antigravity browser agent (optional) | n/a | n/a | browser testing outside the Claude quota |
| Review of the full diff before ship | subagent | opus | high | logic plus privacy claims |
| Second-opinion review | Codex `exec -s read-only` | n/a | n/a | independent eyes on the ChatGPT quota, cheap to check |
Codex handoffs: read-only review before Stage 6.
Antigravity handoffs: optional Stage 4 UI test.
Switch needed: build in a new session at sonnet/medium.
