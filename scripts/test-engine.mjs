// Engine accuracy test against the NATIVE Stockfish 19 binary over UCI.
// No mocks: spawns ~/.local/bin/stockfish (or STOCKFISH_PATH).
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BIN = process.env.STOCKFISH_PATH || join(homedir(), '.local', 'bin', 'stockfish');

function runUci(commands, { timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(BIN, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', reject);
    const timer = setTimeout(() => { p.kill(); reject(new Error('timeout')); }, timeout);
    (async () => {
      for (const c of commands) {
        if (typeof c === 'string') p.stdin.write(c + '\n');
        else { await new Promise((r) => setTimeout(r, c.sleep)); }
      }
    })();
    p.stdin.write('');
    // collect until last command's expected marker appears; simpler: wait fixed, then quit
    setTimeout(() => {
      p.stdin.write('quit\n');
      setTimeout(() => { clearTimeout(timer); resolve(out); }, 800);
    }, commands.reduce((a, c) => a + (typeof c === 'object' ? c.sleep : 300), 0));
  });
}

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`ok - ${name}`); }
  else { fail++; console.log(`FAIL - ${name} ${extra}`); }
}

// Test 1: identity is Stockfish 19
const id = await runUci(['uci', { sleep: 1500 }], { timeout: 20000 });
check('engine identifies as Stockfish 19', /id name Stockfish 19/.test(id), id.split('\n').slice(0, 4).join(' | '));

// Test 2: mate in 1 — White: Kh6, Qg5 vs Black Kh8? Use simple: FEN 7k/5Q2/6K1/8/8/8/8/8 w - - (Qf7#? actually Qg7#). Bestmove should deliver mate.
const mate = await runUci([
  'uci', { sleep: 1200 },
  'isready', { sleep: 800 },
  'position fen 7k/5Q2/6K1/8/8/8/8/8 w - - 0 1',
  'go depth 10', { sleep: 6000 }
], { timeout: 30000 });
const bm = (mate.match(/bestmove (\S+)/) || [])[1];
check('mate-in-1 found', bm === 'f7g7' || bm === 'f7f8', `bestmove=${bm}`);

// Test 3: startpos analysis returns a sane bestmove at low depth
const start = await runUci([
  'uci', { sleep: 1200 },
  'isready', { sleep: 800 },
  'setoption name MultiPV value 3',
  'position startpos',
  'go depth 12', { sleep: 12000 }
], { timeout: 40000 });
const bm2 = (start.match(/bestmove (\S+)/) || [])[1];
const infoCount = (start.match(/multipv 1/g) || []).length;
check('startpos bestmove sane', /^(e2e4|d2d4|g1f3|c2c4|e2e3)$/.test(bm2 || ''), `bestmove=${bm2}`);
check('multipv info lines emitted', infoCount > 0, `multipv1-lines=${infoCount}`);

// Test 4: illegal-ish position handling — engine should not crash on stalemate fen
const stale = await runUci([
  'uci', { sleep: 1200 },
  'isready', { sleep: 800 },
  'position fen 7k/5Q2/6K1/8/8/8/8/8 b - - 0 1',
  'go depth 5', { sleep: 4000 }
], { timeout: 30000 });
check('stalemate position handled', /bestmove/.test(stale), stale.slice(-200));

console.log(`\nengine: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
