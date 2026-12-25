# Chessmaster AI 2.0 — Zero-Install Edition

![OSS Club · Winter ’27](./oss-club-light.svg)

Local-first chess coach: practice board, completed-game review, spaced-repetition
blunder drills, and a minimal Chrome extension shell. Runs entirely on your
machine. **No live-game assistance exists or ever will (by design).**

## What's new in 2.0

- **Zero-install engine:** Stockfish 19 lite runs as a single-threaded WASM
  build inside a Web Worker (`stockfish@19.0.1`, bundled via
  `apps/web/public/engine/`). No server, no token, no SharedArrayBuffer — it
  works on any static host.
- **Auto engine selection:** the client health-checks the local Turbo bridge
  (`127.0.0.1:28511`, 400 ms timeout + bearer auth probe). Reachable and
  authorized -> **Turbo · Native Stockfish 19**; otherwise -> **Browser ·
  Stockfish WASM** with zero error banners. Power users can force
  Auto / Browser WASM / Local Turbo in Settings.
- **1-click game import:** fetch your latest 10 completed games from Lichess
  (`api/games/user`) or Chess.com (`pub/player/.../games/archives`) — public
  APIs, no credentials. Plus 3 built-in instructional games (Opera Game,
  Blunder Study, Endgame) for instant review.
- **Evaluation timeline:** an SVG chart of White's advantage across every
  reviewed ply with blunder/mistake markers; click any point to jump to it.
- **Spaced repetition:** "Retry your blunders" items use a 1-3-7-14-30 day
  interval schedule; misses reschedule immediately. A due-now counter, next-due
  CTA, streak badges, and 3 verified starter drills are built in.

## Architecture

```
apps/web            Vite + React + TypeScript + chess.js
  src/wasm-engine.ts      UCI line parser + serialized Web Worker wrapper
                          (same AnalyzeResult shape as the Turbo bridge)
  src/engine-client.ts    backend resolution (auto/browser/turbo), settings,
                          score + UCI helpers
  src/coach/              tactics.ts (grounded facts) · explain.ts (coach voice)
                          review.ts (mistake classification)
                          storage.ts (local memory + SRS retry queue + starter drills)
                          importers.ts (Lichess ndjson / Chess.com archive)
                          samples.ts (3 built-in instructional PGNs)
  src/components/         Board · ReviewPanel (import strip + eval timeline)
                          TrainingPanel (SRS practice queue)
  public/engine/          stockfish-19-lite-single.{js,wasm} — copied from
                          node_modules by scripts/copy-engine-assets.mjs
                          (predev/prebuild hooks)
packages/engine     Optional local Turbo bridge -> native Stockfish 19 over
                    UCI (127.0.0.1:28511, bearer token, CORS localhost-only)
extension/          Chrome MV3 shell (popup + side panel). Permissions:
                    sidePanel + storage only; host permissions localhost-only;
                    CSP allows wasm-unsafe-eval so the WASM engine runs inside
                    the extension too.
scripts/            test-phase1 (rules) · test-engine (UCI vs native binary)
                    test-coach (explanation grounding) · test-v2 (2.0 suites)
                    test-extension (anti-cheat guardrails)
```

## Install & run

```sh
npm install
npm run dev:web     # http://127.0.0.1:28510/ — engine works immediately (WASM)
```

Optional Turbo mode (full-strength native engine, deeper analysis):

```sh
npm run engine      # starts the 127.0.0.1:28511 bridge, prints TOKEN=
# paste the token into Settings -> Token -> Save
```

## Test

```sh
npm run test:all    # phase1 rules + native-engine + coach + v2 + extension guardrails
npm run test:v2     # just the 2.0 suites (UCI parity, importers, SRS, fallback)
```

## Static deploy

`npm run build:web` produces `apps/web/dist/` — a fully static bundle
containing the WASM worker (`dist/engine/`). Deploy the folder to any static
host (e.g. chess.creativegrace.tech); no headers or server logic are needed.

## Anti-cheat guarantee

The Chrome extension never gains live-game assistance:

- No content scripts — it cannot touch chess.com, lichess.org, or any page.
- Permissions are `sidePanel` + `storage` only; host access is localhost-only.
- `scripts/test-extension.mjs` fails CI if any of this changes.
- Online play support = analysing completed, user-imported PGNs only.

## Honest limits

- Browser WASM is single-threaded (depth capped at 14) — fine for review and
  drills; Turbo mode is the strong option for deep analysis.
- Promotion auto-queens (choice UI not built).
- Opponent replies are engine-checked at reduced depth — strong, but not
  predictions of what a human will play; the UI says so everywhere.
- Review speed ~2 engine calls per move; long games take minutes in WASM
  (tune ms/move).
- No paid APIs, no accounts, no cloud, no telemetry — by design.
