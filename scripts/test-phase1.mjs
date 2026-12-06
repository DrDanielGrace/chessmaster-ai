// Phase 1 rule tests: legal/illegal moves, castling, en passant, promotion,
// check, checkmate, stalemate, draws. Uses chess.js (same lib as the UI).
import { Chess } from 'chess.js';

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log(`ok - ${name}`); }
  catch (e) { fail++; console.log(`FAIL - ${name}: ${e.message}`); }
}
function assert(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }

// 1. Legal + illegal
t('startpos has 20 legal moves', () => {
  const c = new Chess();
  assert(c.moves().length === 20, `got ${c.moves().length}`);
});
t('illegal move throws', () => {
  const c = new Chess();
  let threw = false;
  try { c.move('e2e5'); } catch { threw = true; }
  assert(threw, 'e2e5 should be illegal');
});

// 2. Castling (kingside) — clear the path first
t('kingside castling works', () => {
  const c = new Chess();
  c.move('e4'); c.move('e5'); c.move('Nf3'); c.move('Nc6'); c.move('Bc4'); c.move('Bc5');
  const m = c.move('O-O');
  assert(m && m.san === 'O-O', `got ${m && m.san}`);
});

// 3. En passant
t('en passant capture works', () => {
  const c = new Chess('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 1');
  const m = c.move('exd6');
  assert(m && m.flags.includes('e'), `flags=${m && m.flags}`);
});

// 4. Promotion
t('promotion to queen', () => {
  const c = new Chess('8/5P1k/8/8/8/8/6K1/8 w - - 0 1');
  const m = c.move({ from: 'f7', to: 'f8', promotion: 'q' });
  assert(m && m.promotion === 'q', `got ${m && m.promotion}`);
});

// 5. Check detection
t("fool's mate is checkmate", () => {
  const c = new Chess();
  c.move('f3'); c.move('e5'); c.move('g4'); c.move('Qh4');
  assert(c.isCheckmate(), 'should be checkmate');
  assert(c.isGameOver(), 'game should be over');
});

// 6. Scholar's mate
t("scholar's mate", () => {
  const c = new Chess();
  ['e4','e5','Qh5','Nc6','Bc4','Nf6','Qxf7'].forEach((s) => c.move(s));
  assert(c.isCheckmate(), 'should be mate');
});

// 7. Stalemate
t('stalemate detected', () => {
  const c = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert(c.isStalemate(), 'should be stalemate');
  assert(c.isDraw(), 'stalemate is a draw');
});

// 8. Insufficient material
t('K vs K is draw', () => {
  const c = new Chess('8/8/4k3/8/8/4K3/8/8 w - - 0 1');
  assert(c.isDraw(), 'should be draw');
});

// 9. Undo restores
t('undo works', () => {
  const c = new Chess();
  const before = c.fen();
  c.move('e4');
  c.undo();
  assert(c.fen() === before, 'fen mismatch after undo');
});

// 10. Move history + FEN round-trip
t('history and fen', () => {
  const c = new Chess();
  c.move('e4'); c.move('e5'); c.move('Nf3');
  assert(c.history().join(',') === 'e4,e5,Nf3', c.history().join(','));
  const c2 = new Chess(c.fen());
  assert(c2.fen() === c.fen(), 'fen round-trip failed');
});

// 11. Queenside castling rights removed after king move
t('king move removes castling rights', () => {
  const c = new Chess('r3k2r/pppppppp/8/8/8/8/PPPP1PPP/R3K2R w KQkq - 0 1');
  c.move('Ke2');
  const rights = c.fen().split(' ')[2];
  assert(!rights.includes('K') && !rights.includes('Q'), 'white rights should be gone: ' + c.fen());
});

console.log(`\nphase1-rules: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
