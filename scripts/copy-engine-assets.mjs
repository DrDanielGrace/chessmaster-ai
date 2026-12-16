// Copies the single-threaded Stockfish 19 WASM worker into apps/web/public/engine/
// so Vite serves it verbatim in dev AND ships it in `vite build` output.
// lite-single needs NO SharedArrayBuffer / COOP-COEP headers — works on any
// static host. Re-runs on `npm run dev` and `npm run build` (pre scripts).
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'stockfish', 'bin');
const out = join(root, 'apps', 'web', 'public', 'engine');

const FILES = ['stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm'];
mkdirSync(out, { recursive: true });
for (const f of FILES) {
  const from = join(src, f);
  if (!existsSync(from)) {
    console.error(`Missing ${from} — run npm install first (package: stockfish).`);
    process.exit(1);
  }
  copyFileSync(from, join(out, f));
  console.log(`copied ${f}`);
}
console.log(`engine assets -> apps/web/public/engine/`);
