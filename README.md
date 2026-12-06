# ♞ Chessmaster AI 2.0 — Phases 1–5 complete

Local-first chess coach. Practice board, game review, training dashboard and a
minimal Chrome extension shell. **No live assistance features exist (by design).**

## Verified facts

- **Stockfish 19** is the current official release (5 Sept 2026, official-stockfish/Stockfish tag `sf_19`). Native `stockfish-macos-universal` binary verified on Apple M3 Pro (arm64): `id name Stockfish 19`.
- **Why a local engine process instead of in-browser WASM (trade-off):**
  - Native ARM binary = full strength on Apple Silicon, no 94 MB WASM download.
  - Chrome MV3 restricts `SharedArrayBuffer`/threads needed by the strong multi-threaded WASM build; single-threaded WASM is weaker.
  - A `127.0.0.1`-only bridge with a bearer token keeps everything on your machine and is simpler to test accurately.
  - Cost: you run `npm run dev:all` (one command) so the engine sidecar is up.

## Architecture

```
apps/web            Vite + React + TypeScript + chess.js (board, rules, arrows, eval bar)
apps/web/src/coach  tactics.ts (grounded facts) · explain.ts (UK-English coach)
                    review.ts (mistake classification) · storage.ts (local memory)
apps/web/src/components  Board · ReviewPanel (PGN) · TrainingPanel (dashboard)
packages/engine     Node bridge → native Stockfish 19 over UCI (localhost:28511, token auth)
extension/          Chrome MV3 shell (popup + side panel), minimal permissions
scripts/            real tests: test-phase1 (rules), test-engine (UCI vs binary),
                    test-coach (explanation accuracy), test-extension (guardrails)
```

- `chess.js` = legal moves only. Every engine suggestion is validated against legal
  moves before an arrow is drawn (`isUciLegal` gate).
- Explanations only cite checks, captures, hanging pieces and safety facts computed
  from the position. Referenced moves are asserted legal in tests. If the engine's
  idea is unclear, the coach says so.
- Coaching modes change wording/emphasis only — all modes recommend the same move
  (tested).
- Privacy: engine + games stay on your Mac. CORS allows only `127.0.0.1/localhost`
  and `chrome-extension://`. Token file `~/.config/chessmaster/token` (0600).
  Training data lives in browser local storage. No telemetry.

## Install (no admin password needed)

Node 20 + Stockfish 19 live under `~/.local/` (Homebrew was not needed).
Add to your shell once (`~/.zshrc`):

```sh
export PATH="$HOME/.local/bin:$HOME/.local/tools/node/bin:$PATH"
```

Then:

```sh
cd "/Users/danielgrace/Documents/Software Engineering/OpenCode/chessmaster-ai"
export PATH="$HOME/.local/bin:$HOME/.local/tools/node/bin:$PATH"
npm install
```

## Run

```sh
npm run dev:all
# web UI:  http://127.0.0.1:28510/
# engine:  http://127.0.0.1:28511 (token printed in terminal)
```

Paste the printed `TOKEN=` into the web UI **Settings → Token → Save**.
Press **Test engine**, then **Analyse (Stockfish)**.

Tabs: **Practice board** (analysis, explanations, opponent replies, retries) ·
**Game review** (paste completed-game PGN, incl. from your Chess.com archive) ·
**Training & dashboard** (modes, weaknesses, practice queue).

## Test

```sh
npm run test:all   # 34 checks: 12 rules + 5 engine + 9 coach + 8 extension
```

## Chrome extension (Phase 5)

```sh
npm run build:web && npm run package:extension
```

Load `extension/dist/` via `chrome://extensions` → Developer mode → Load unpacked.
Guardrails (tested): MV3, no content scripts, permissions only `sidePanel`+`storage`,
hosts local-only, zero chess.com access. Chess.com support = analysing
user-pasted completed PGNs only.

## Colours

- 🟩 green = recommended move · 🔵 blue = defensive move (in check)
- 🟥 red dashed = opponent check / loose piece (local scan, not a prediction)
- 🟨 yellow = key squares · eval bar = engine score for side to move

## Honest limits

- Promotion auto-queens (choice UI not built).
- Opponent replies are engine-checked at reduced depth — strong, but not predictions
  of what a human will play; the UI says this everywhere.
- Review speed ≈ 2 engine calls per move; long games take minutes (tune ms/move).
- No Leela Chess Zero yet (optional later phase, never required).
- No paid APIs, no accounts, no cloud — by design.

## Verified facts

- **Stockfish 19** is the current official release (5 Sept 2026, official-stockfish/Stockfish tag `sf_19`). Native `stockfish-macos-universal` binary verified on this Mac (Apple M3 Pro, arm64): `id name Stockfish 19`.
- **Why a local engine process instead of in-browser WASM (trade-off):**
  - Native ARM binary = full strength on Apple Silicon, no 94 MB WASM download.
  - Chrome MV3 restricts `SharedArrayBuffer`/threads needed by the strong multi-threaded WASM build; single-threaded WASM is weaker.
  - A `127.0.0.1`-only bridge with a bearer token keeps everything on your machine and is simpler to test accurately.
  - Cost: you run `npm run dev:all` (one command) so the engine sidecar is up. WASM remains a possible later option.

## Architecture

```
apps/web          Vite + React + TypeScript + chess.js (board, rules, arrows, eval bar)
packages/engine   Node bridge → native Stockfish 19 over UCI (localhost:28511, token auth)
extension/        Chrome MV3 shell (popup + side panel), minimal permissions
scripts/          real tests (no mocks): test-phase1 (rules), test-engine (UCI vs binary)
```

- `chess.js` = legal moves only. The engine never moves pieces directly; every engine
  suggestion is validated against legal moves before an arrow is drawn.
- Privacy: engine + games stay on your Mac. CORS allows only `127.0.0.1/localhost`
  and `chrome-extension://`. Token file `~/.config/chessmaster/token` (0600). No telemetry.

## Install (no admin password needed)

Tools were installed locally (no sudo): Node 20 + Stockfish 19 under `~/.local/`.
Add to your shell once (`~/.zshrc`):

```sh
export PATH="$HOME/.local/bin:$HOME/.local/tools/node/bin:$PATH"
```

Then:

```sh
cd "/Users/danielgrace/Documents/Software Engineering/OpenCode/chessmaster-ai"
export PATH="$HOME/.local/bin:$HOME/.local/tools/node/bin:$PATH"
npm install
```

## Run

```sh
npm run dev:all
# web UI:  http://127.0.0.1:28510/
# engine:  http://127.0.0.1:28511 (token printed in terminal)
```

Paste the printed `TOKEN=` into the web UI **Settings → Token → Save**.
Press **Test engine**, then **Analyse (Stockfish)**.

## Test

```sh
npm run test:phase1
```

Covers: 20 opening moves, illegal rejection, kingside castling, en passant,
promotion, Fool's mate + Scholar's mate, stalemate/draws, undo, FEN round-trip,
engine identity (must say `Stockfish 19`), mate-in-1, startpos sanity, MultiPV.

## Colours

- 🟩 green = recommended move · 🔵 blue = defensive move (in check)
- 🟥 red dashed = opponent capture/check idea (local legal-move scan, not a prediction)
- 🟨 yellow = key squares · eval bar = engine score for side to move

## Honest limits (Phase 1)

- Promotion auto-queens (choice UI later).
- Opponent prediction = engine alternative lines + local capture scan; full interactive
  move-tree, coaching explanations, PGN review, training and dashboard are Phases 2–4.
- Chrome extension = launcher shell; website integrations come only in Phase 5 after
  the practice system is proven, and live human-game assistance will never be added.
