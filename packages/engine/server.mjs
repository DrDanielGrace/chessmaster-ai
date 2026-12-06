// Chessmaster AI 2.0 — local Stockfish bridge (Phase 1).
// Runs ONLY on 127.0.0.1, requires a bearer token, no telemetry, no external calls.
// Wraps the native Stockfish 19 binary over UCI via stdin/stdout.
//
// Env:
//   STOCKFISH_PATH — path to stockfish binary (default: $HOME/.local/bin/stockfish)
//   CM_PORT        — default 28511
//   CM_TOKEN       — if unset, a random token is created at ~/.config/chessmaster/token (0600)

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PORT = Number(process.env.CM_PORT || 28511);
const HOST = '127.0.0.1';
const STOCKFISH_PATH =
  process.env.STOCKFISH_PATH || join(homedir(), '.local', 'bin', 'stockfish');

const CONFIG_DIR = join(homedir(), '.config', 'chessmaster');
const TOKEN_FILE = join(CONFIG_DIR, 'token');

function getToken() {
  if (process.env.CM_TOKEN) return process.env.CM_TOKEN;
  try {
    mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    if (existsSync(TOKEN_FILE)) {
      const t = readFileSync(TOKEN_FILE, 'utf8').trim();
      if (t.length >= 16) return t;
    }
    const t = randomBytes(32).toString('hex');
    writeFileSync(TOKEN_FILE, t + '\n', { mode: 0o600 });
    chmodSync(TOKEN_FILE, 0o600);
    return t;
  } catch {
    return 'dev-token-change-me';
  }
}
const TOKEN = getToken();

// ---- UCI engine wrapper (single persistent process, queued) ----
const proc = spawn(STOCKFISH_PATH, [], { stdio: ['pipe', 'pipe', 'inherit'] });
proc.on('error', (e) => {
  console.error(`[engine] failed to start ${STOCKFISH_PATH}: ${e.message}`);
  process.exit(1);
});

let buffer = '';
let resolvers = [];
proc.stdout.setEncoding('utf8');
proc.stdout.on('data', (d) => {
  buffer += d;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (line) dispatchLine(line);
  }
});

function dispatchLine(line) {
  const r = resolvers.shift();
  // Most commands are request/response via waitFor(); info lines are consumed by listeners.
  if (r) r(line);
}

function send(cmd) {
  proc.stdin.write(cmd + '\n');
}

function waitFor(predicate, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      resolvers = resolvers.filter((x) => x !== onLine);
      reject(new Error('engine timeout waiting for: ' + predicate.name || 'condition'));
    }, timeoutMs);
    function onLine(line) {
      if (predicate(line)) {
        clearTimeout(timer);
        resolve(line);
      } else {
        resolvers.push(onLine); // keep waiting
      }
    }
    resolvers.push(onLine);
  });
}

async function uciReady() {
  send('uci');
  await waitFor((l) => l === 'uciok');
  send('isready');
  await waitFor((l) => l === 'readyok');
}

function setOptions(opts = {}) {
  for (const [k, v] of Object.entries(opts)) {
    if (v === undefined || v === null || v === '') continue;
    send(`setoption name ${k} value ${v}`);
  }
}

/**
 * Analyse a position. Returns { bestmove, ponder, info } where info is the
 * final MultiPV lines keyed by multipv number.
 */
async function analyze({ fen, moves = [], depth = 18, multipv = 3, movetime = 0, threads = 4, hash = 256 }) {
  setOptions({ Threads: threads, Hash: hash, MultiPV: multipv });
  send('isready');
  await waitFor((l) => l === 'readyok');

  const pos = fen === 'startpos' ? `position startpos moves ${moves.join(' ')}`.trim() : `position fen ${fen}${moves.length ? ' moves ' + moves.join(' ') : ''}`;
  send(pos);

  return new Promise((resolve, reject) => {
    const lines = { 1: null, 2: null, 3: null, 4: null, 5: null };
    const timer = setTimeout(() => reject(new Error('analysis timeout')), 120000);
    function onLine(line) {
      if (line.startsWith('info ') && line.includes(' pv ')) {
        const m = line.match(/multipv (\d+)/);
        const idx = m ? Number(m[1]) : 1;
        const scoreM = line.match(/score (cp|mate) (-?\d+)/);
        const depthM = line.match(/depth (\d+)/);
        const pvM = line.match(/ pv (.+)$/);
        if (pvM) {
          lines[idx] = {
            multipv: idx,
            depth: depthM ? Number(depthM[1]) : depth,
            scoreType: scoreM ? scoreM[1] : 'cp',
            score: scoreM ? Number(scoreM[2]) : 0,
            pv: pvM[1].trim().split(/\s+/),
            raw: line
          };
        }
        resolvers.push(onLine);
        return;
      }
      if (line.startsWith('bestmove')) {
        clearTimeout(timer);
        const parts = line.split(/\s+/);
        resolve({
          bestmove: parts[1] || '(none)',
          ponder: parts[3] || null,
          lines: Object.values(lines).filter(Boolean)
        });
        return;
      }
      resolvers.push(onLine);
    }
    resolvers.push(onLine);
    send(movetime > 0 ? `go movetime ${movetime}` : `go depth ${depth}`);
  });
}

// ---- HTTP API ----
function cors(req, res) {
  const origin = req.headers.origin || '';
  // Only allow local web UI and any chrome-extension:// page. Never '*'.
  const allowed =
    origin.startsWith('http://127.0.0.1:') ||
    origin.startsWith('http://localhost:') ||
    origin.startsWith('chrome-extension://');
  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  return allowed;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (c) => {
      s += c;
      if (s.length > 256 * 1024) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(s));
    req.on('error', reject);
  });
}

const server = createServer(async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url || '/', 'http://127.0.0.1');

  if (url.pathname === '/api/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, engine: 'stockfish', path: STOCKFISH_PATH }));
    return;
  }

  if (url.pathname === '/api/engine-info' && req.method === 'GET') {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorised' }));
      return;
    }
    send('uci');
    const idLines = [];
    const done = waitFor((l) => {
      if (l.startsWith('id ')) idLines.push(l);
      return l === 'uciok';
    });
    try {
      await done;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, id: idLines }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(e.message || e) }));
    }
    return;
  }

  if (url.pathname === '/api/analyze' && req.method === 'POST') {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorised — check your local token in Settings' }));
      return;
    }
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const fen = body.fen;
      if (!fen || typeof fen !== 'string') throw new Error('missing fen');
      const depth = Math.min(30, Math.max(1, Number(body.depth || 18)));
      const multipv = Math.min(5, Math.max(1, Number(body.multipv || 3)));
      const movetime = Math.min(30000, Math.max(0, Number(body.movetime || 0)));
      const threads = Math.min(16, Math.max(1, Number(body.threads || 4)));
      const hash = Math.min(4096, Math.max(16, Number(body.hash || 256)));
      const moves = Array.isArray(body.moves) ? body.moves.slice(0, 512) : [];
      const result = await analyze({ fen, moves, depth, multipv, movetime, threads, hash });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, fen, depth, multipv, ...result }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(e.message || e) }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(PORT, HOST, async () => {
  try {
    await uciReady();
    console.log(`[chessmaster-engine] listening on http://${HOST}:${PORT}`);
    console.log(`[chessmaster-engine] stockfish: ${STOCKFISH_PATH}`);
    console.log(`[chessmaster-engine] token file: ${TOKEN_FILE}`);
    console.log(`[chessmaster-engine] paste this token into the web UI Settings (stored only in your browser):`);
    console.log(`[chessmaster-engine] TOKEN=${TOKEN}`);
  } catch (e) {
    console.error('[engine] UCI handshake failed:', e.message);
    process.exit(1);
  }
});
