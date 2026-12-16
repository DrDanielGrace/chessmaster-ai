// 2.0 tests: UCI parsing parity, game importers, SRS drills, engine
// backend resolution. Run with: tsx scripts/test-v2.ts
import { Chess } from 'chess.js';
import { parseUciInfoLine, normalizeAnalyzeLines } from '../apps/web/src/wasm-engine';
import {
  analyzePosition,
  getLastEngineKind,
  getSettings,
  resolveEngineBackend,
  saveSettings
} from '../apps/web/src/engine-client';
import { parseChessComGames, parseLichessNdjson } from '../apps/web/src/coach/importers';
import { SAMPLE_GAMES } from '../apps/web/src/coach/samples';
import {
  STARTER_DRILLS,
  getDueQueue,
  getQueue,
  loadStarterDrills,
  memoryStore,
  recordAttempt,
  enqueueRetry
} from '../apps/web/src/coach/storage';

let pass = 0, fail = 0;
const jobs: { name: string; fn: () => void | Promise<void> }[] = [];
function t(name: string, fn: () => void | Promise<void>) {
  jobs.push({ name, fn });
}
function assert(c: unknown, msg: string): asserts c { if (!c) throw new Error(msg); }

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-01-01T00:00:00Z');

t('UCI info line parses cp scores verbatim (server sign parity)', () => {
  const l = parseUciInfoLine('info depth 12 seldepth 15 multipv 2 score cp -45 nodes 12345 pv e2e4 e7e5 g1f3');
  assert(l, 'should parse');
  // server.mjs copies the raw UCI score verbatim (side-to-move) — identical here.
  assert(l.multipv === 2 && l.depth === 12, `multipv/depth: ${l.multipv}/${l.depth}`);
  assert(l.scoreType === 'cp' && l.score === -45, `score: ${l.scoreType} ${l.score}`);
  assert(l.pv.join(' ') === 'e2e4 e7e5 g1f3', `pv: ${l.pv}`);
});

t('UCI info line parses mate scores', () => {
  const l = parseUciInfoLine('info depth 20 multipv 1 score mate 3 pv f7g7 h8g8 g6h7');
  assert(l && l.scoreType === 'mate' && l.score === 3, `got ${JSON.stringify(l)}`);
});

t('UCI info line edge cases', () => {
  assert(parseUciInfoLine('info depth 5 nodes 100 nps 42') === null, 'no pv -> null');
  assert(parseUciInfoLine('bestmove e2e4 ponder e7e5') === null, 'not info -> null');
  const l = parseUciInfoLine('info depth 3 pv e2e4');
  assert(l && l.multipv === 1 && l.scoreType === 'cp' && l.score === 0, `defaults: ${JSON.stringify(l)}`);
});

t('normalizeAnalyzeLines keeps deepest line per multipv, sorted 1..5', () => {
  const m = new Map<number, ReturnType<typeof parseUciInfoLine>>();
  for (const raw of [
    'info depth 5 multipv 1 score cp 20 pv e2e4',
    'info depth 5 multipv 2 score cp 10 pv d2d4',
    'info depth 10 multipv 2 score cp 30 pv c2c4',
    'info depth 10 multipv 1 score cp 40 pv g1f3'
  ]) {
    const p = parseUciInfoLine(raw)!;
    m.set(p.multipv, p);
  }
  const lines = normalizeAnalyzeLines(m);
  assert(lines.length === 2, `expected 2 lines, got ${lines.length}`);
  assert(lines[0].multipv === 1 && lines[0].pv[0] === 'g1f3' && lines[0].score === 40, 'deepest multipv1 kept, sorted first');
  assert(lines[1].multipv === 2 && lines[1].pv[0] === 'c2c4' && lines[1].score === 30, 'deepest multipv2 kept');
});

t('parseLichessNdjson maps real-shaped records', () => {
  const ndjson = [
    JSON.stringify({
      id: 'abc12345', rated: true, speed: 'blitz', winner: 'white',
      players: { white: { user: { name: 'Alice' } }, black: { user: { name: 'Bob' } } },
      lastMoveAt: 1735689600000, pgn: '1. e4 e5 1-0'
    }),
    'not json at all', '',
    JSON.stringify({ id: 'noPgn999', players: {} }), // no pgn -> skipped
    JSON.stringify({
      id: 'draw0001', speed: 'rapid',
      players: { white: { user: { name: 'Cara' } }, black: { user: { name: 'Dan' } } },
      createdAt: 1735689600000, pgn: '1. d4 d5 1/2-1/2'
    })
  ].join('\n');
  const games = parseLichessNdjson(ndjson);
  assert(games.length === 2, `expected 2, got ${games.length}`);
  assert(games[0].source === 'lichess' && games[0].white === 'Alice' && games[0].black === 'Bob', `players: ${JSON.stringify(games[0])}`);
  assert(games[0].result === '1-0' && games[0].timeClass === 'blitz', `result/timeclass: ${games[0].result}/${games[0].timeClass}`);
  assert(games[0].url === 'https://lichess.org/abc12345', `url: ${games[0].url}`);
  assert(games[1].result === '1/2-1/2', `draw result: ${games[1].result}`);
  assert(parseLichessNdjson('').length === 0 && parseLichessNdjson('garbage\n').length === 0, 'malformed safe');
});

t('parseChessComGames maps archive JSON and drops entries without PGN', () => {
  const games = parseChessComGames({
    games: [
      {
        url: 'https://www.chess.com/game/live/111', time_class: 'blitz',
        end_time: 1735689600, pgn: '[White "W"][Black "B"] 1. e4 e5 1-0',
        white: { username: 'W', rating: 1500, result: 'win' },
        black: { username: 'B', rating: 1400, result: 'checkmated' }
      },
      {
        url: 'https://www.chess.com/game/live/222', time_class: 'daily',
        end_time: 1735776000, // no pgn -> skipped
        white: { username: 'W', result: 'agreed' },
        black: { username: 'B', result: 'agreed' }
      },
      {
        url: 'https://www.chess.com/game/live/333', time_class: 'rapid',
        end_time: 1735862400, pgn: '[White "W"][Black "B"] 1. d4 d5 0-1',
        white: { username: 'W', result: 'resigned' },
        black: { username: 'B', result: 'win' }
      }
    ]
  });
  assert(games.length === 2, `expected 2, got ${games.length}`);
  assert(games[0].result === '1-0' && games[1].result === '0-1', `results: ${games.map((g) => g.result)}`);
  assert(games[0].source === 'chesscom' && games[0].timeClass === 'blitz', 'fields');
  assert(parseChessComGames(null).length === 0 && parseChessComGames({ games: 'x' }).length === 0, 'malformed safe');
});

t('SRS schedule expands 1 -> 3 -> 7 -> 14 -> 30 days', () => {
  const s = memoryStore();
  const q = enqueueRetry(s, { fen: 'f', bestUci: 'e2e4', bestSan: 'e4', source: 't', category: 'tactics' });
  const expectDays = [1, 3, 7, 14, 30, 30];
  let when = new Date(NOW);
  for (let i = 0; i < expectDays.length; i++) {
    recordAttempt(s, q.id, true, when);
    const item = getQueue(s)[0];
    assert(item.streak === i + 1, `streak ${item.streak} != ${i + 1}`);
    assert(item.intervalDays === expectDays[i], `interval ${item.intervalDays} != ${expectDays[i]}`);
    const due = Date.parse(item.nextDue!);
    assert(Math.abs(due - (when.getTime() + expectDays[i] * DAY)) < 1000, `nextDue for ${expectDays[i]}d`);
    when = new Date(when.getTime() + expectDays[i] * DAY + DAY);
  }
});

t('miss resets streak and makes item immediately due', () => {
  const s = memoryStore();
  const q = enqueueRetry(s, { fen: 'f', bestUci: 'e2e4', bestSan: 'e4', source: 't', category: 'tactics' });
  recordAttempt(s, q.id, true, NOW);
  recordAttempt(s, q.id, true, new Date(NOW.getTime() + 2 * DAY));
  assert(getQueue(s)[0].streak === 2, 'streak 2');
  recordAttempt(s, q.id, false, new Date(NOW.getTime() + 3 * DAY));
  const item = getQueue(s)[0];
  assert(item.streak === 0 && item.intervalDays === 0, `after miss: ${JSON.stringify(item)}`);
  assert(Date.parse(item.nextDue!) <= new Date(NOW.getTime() + 3 * DAY).getTime(), 'due immediately');
});

t('getDueQueue returns only due items, unscheduled items count as due', () => {
  const s = memoryStore();
  const a = enqueueRetry(s, { fen: 'fa', bestUci: 'e2e4', bestSan: 'e4', source: 't', category: 'tactics' });
  const b = enqueueRetry(s, { fen: 'fb', bestUci: 'd2d4', bestSan: 'd4', source: 't', category: 'tactics' });
  recordAttempt(s, a.id, true, NOW); // a due +1 day
  recordAttempt(s, b.id, true, NOW); // b due +1 day
  assert(getDueQueue(s, NOW).length === 0, 'nothing due at NOW');
  assert(getDueQueue(s, new Date(NOW.getTime() + 2 * DAY)).length === 2, 'both due in 2 days');
  const s2 = memoryStore();
  enqueueRetry(s2, { fen: 'fc', bestUci: 'e2e4', bestSan: 'e4', source: 't', category: 'tactics' });
  assert(getDueQueue(s2).length === 1, 'unscheduled item is due');
});

t('STARTER_DRILLS: every bestUci is legal and matches bestSan', () => {
  assert(STARTER_DRILLS.length === 3, `expected 3 drills, got ${STARTER_DRILLS.length}`);
  for (const d of STARTER_DRILLS) {
    const c = new Chess(d.fen);
    const move = c.moves({ verbose: true }).find((m) => m.from + m.to + (m.promotion || '') === d.bestUci);
    assert(move, `${d.bestUci} not legal in ${d.fen}`);
    assert(move.san === d.bestSan, `san ${move.san} != ${d.bestSan}`);
  }
  const s = memoryStore();
  assert(getQueue(s).length === 0, 'empty first');
  loadStarterDrills(s);
  assert(getQueue(s).length === 3, 'loaded 3');
  loadStarterDrills(s);
  assert(getQueue(s).length === 3, 'load is idempotent');
});

t('SAMPLE_GAMES: every PGN parses and has moves', () => {
  assert(SAMPLE_GAMES.length === 3, `expected 3 samples, got ${SAMPLE_GAMES.length}`);
  for (const g of SAMPLE_GAMES) {
    const c = new Chess();
    let n = 0;
    try {
      c.loadPgn(g.pgn);
      n = c.history().length;
    } catch (e) {
      throw new Error(`${g.title} failed to parse: ${(e as Error).message}`);
    }
    assert(n > 0, `${g.title} has no moves`);
  }
});

t('engine client: auto mode falls back to browser when turbo unreachable', async () => {
  saveSettings({ ...getSettings(), engineMode: 'auto', token: '', base: 'http://127.0.0.1:1' });
  const kind = await resolveEngineBackend();
  assert(kind === 'browser', `expected browser fallback, got ${kind}`);
});

t('engine client: explicit modes resolve directly', async () => {
  saveSettings({ ...getSettings(), engineMode: 'browser' });
  assert((await resolveEngineBackend()) === 'browser', 'browser forced');
  saveSettings({ ...getSettings(), engineMode: 'turbo' });
  assert((await resolveEngineBackend()) === 'turbo', 'turbo forced');
  saveSettings({ ...getSettings(), engineMode: 'auto' });
});

t('engine client: healthy+authorized turbo wins auto mode', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    if (u.endsWith('/api/health')) return new Response('{"ok":true}', { status: 200 });
    if (u.endsWith('/api/engine-info')) return new Response('{"ok":true,"id":[]}', { status: 200 });
    return new Response('{"ok":true,"bestmove":"e2e4","lines":[]}', { status: 200 });
  }) as typeof fetch;
  try {
    saveSettings({ ...getSettings(), engineMode: 'auto', token: 'test-token', base: 'http://127.0.0.1:28511' });
    const kind = await resolveEngineBackend();
    assert(kind === 'turbo', `expected turbo, got ${kind}`);
    const res = await analyzePosition('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', { depth: 5 });
    assert(res.bestmove === 'e2e4' && res.ok, `analyze result: ${JSON.stringify(res).slice(0, 120)}`);
    assert(getLastEngineKind() === 'turbo', `kind: ${getLastEngineKind()}`);
  } finally {
    globalThis.fetch = orig;
    saveSettings({ ...getSettings(), token: '', engineMode: 'auto' });
  }
});

t('engine client: unauthorized turbo falls back to browser in auto', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    if (u.endsWith('/api/health')) return new Response('{"ok":true}', { status: 200 });
    if (u.endsWith('/api/engine-info')) return new Response('{"error":"unauthorised"}', { status: 401 });
    return new Response('{}', { status: 500 });
  }) as typeof fetch;
  try {
    saveSettings({ ...getSettings(), engineMode: 'auto', token: 'wrong', base: 'http://127.0.0.1:28511' });
    const kind = await resolveEngineBackend();
    assert(kind === 'browser', `expected browser on 401, got ${kind}`);
  } finally {
    globalThis.fetch = orig;
    saveSettings({ ...getSettings(), token: '', engineMode: 'auto' });
  }
});

// Sequential: several tests mutate shared engine settings / fetch.
for (const { name, fn } of jobs) {
  try {
    await fn();
    pass++;
    console.log(`ok - ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL - ${name}: ${(e as Error).message}`);
  }
}
console.log(`\nv2: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
