// Phase 2–4 tests: explanation accuracy, classification, storage. Run with tsx.
// Every tactical claim must be grounded — these tests enforce that.
import { Chess } from 'chess.js';
import { applyUci, computeFacts, isUciLegal, uciToSan } from '../apps/web/src/coach/tactics';
import { buildExplanation, type CoachMode } from '../apps/web/src/coach/explain';
import { classifyLoss } from '../apps/web/src/coach/review';
import { enqueueRetry, getQueue, memoryStore, recordAttempt, recordMistake, weaknessRanking } from '../apps/web/src/coach/storage';
import type { EngineLine } from '../apps/web/src/engine-client';

let pass = 0, fail = 0;
function t(name: string, fn: () => void) {
  try { fn(); pass++; console.log(`ok - ${name}`); }
  catch (e) { fail++; console.log(`FAIL - ${name}: ${(e as Error).message}`); }
}
function assert(c: unknown, msg: string): asserts c { if (!c) throw new Error(msg); }
function line(pv: string[], scoreType: 'cp' | 'mate', score: number): EngineLine {
  return { multipv: 1, depth: 12, scoreType, score, pv, raw: '' };
}
function legalCheck(fen: string, sans: string[]) {
  const c = new Chess(fen);
  const legal = new Set(c.moves());
  for (const s of sans) assert(legal.has(s), `referenced "${s}" is not legal in ${fen}`);
}

// 1. Mate-in-1 explanation names mate and only legal moves
t('mate-in-1 explanation is grounded', () => {
  const fen = '7k/5Q2/6K1/8/8/8/8/8 w - - 0 1';
  const e = buildExplanation(fen, [line(['f7g7'], 'mate', 1)], 'f7g7', 'attack');
  assert(/mate/i.test(e.headline + e.bullets.join(' ')), 'should mention mate: ' + e.bullets.join('|'));
  assert(!e.unclear, 'mate should be clear');
  legalCheck(fen, e.referencedSans);
});

// 2. Hanging queen is detected and mentioned, move refs legal
t('hanging queen detected and explained', () => {
  const fen = '4k3/8/8/3q4/2B5/8/8/4K3 w - - 0 1';
  const facts = computeFacts(new Chess(fen));
  assert(facts.oppHanging.some((h) => h.piece === 'q' && h.square === 'd5'), 'queen d5 should hang: ' + JSON.stringify(facts.oppHanging));
  const e = buildExplanation(fen, [line(['c4d5'], 'cp', 850)], 'c4d5', 'attack');
  assert(/queen/i.test(e.bullets.join(' ')), 'should mention the queen: ' + e.bullets.join('|'));
  legalCheck(fen, e.referencedSans);
});

// 3. Quiet position: beginner mode stays honest, invents nothing
t('quiet startpos stays honest', () => {
  const fen = new Chess().fen();
  const e = buildExplanation(fen, [line(['e2e4'], 'cp', 30)], 'e2e4', 'beginner');
  assert(e.unclear, 'beginner should flag unclear, got: ' + e.bullets.join('|'));
  assert(/no forced tactic/i.test(e.bullets.join(' ')), 'should say no forced tactic found');
  assert(!/hanging|undefended/i.test(e.bullets.join(' ')), 'must not invent hanging pieces');
  legalCheck(fen, e.referencedSans);
});

// 4. Check threat in facts (Qxf7+ available in scholar's-mate setup)
t('check threat appears in facts', () => {
  const c = new Chess();
  c.move('e4'); c.move('e5'); c.move('Qh5'); c.move('Nc6');
  const facts = computeFacts(c); // white to move
  assert(facts.myChecks.some((m) => m.san === 'Qxf7+'), 'Qxf7+ should be listed: ' + JSON.stringify(facts.myChecks.map((m) => m.san)));
});

// 5. In-check defence explanation is defence-framed in words
t('in-check explanation says defensive', () => {
  const c = new Chess();
  c.move('e4'); c.move('e5'); c.move('Qh5'); c.move('Nc6'); c.move('Qxf7');
  assert(c.inCheck() && !c.isCheckmate(), 'black should be in check but not mated');
  const e = buildExplanation(c.fen(), [line(['e8f7'], 'cp', -350)], 'e8f7', 'defence');
  assert(/check/i.test(e.bullets.join(' ')), 'should discuss the check: ' + e.bullets.join('|'));
  legalCheck(c.fen(), e.referencedSans);
});

// 6. Classification thresholds
t('classification thresholds', () => {
  assert(classifyLoss(5, false, false) === 'best', '5cp best');
  assert(classifyLoss(30, false, false) === 'good', '30cp good');
  assert(classifyLoss(100, false, false) === 'inaccuracy', '100cp inaccuracy');
  assert(classifyLoss(200, false, false) === 'mistake', '200cp mistake');
  assert(classifyLoss(400, false, false) === 'blunder', '400cp blunder');
  assert(classifyLoss(20, true, false) === 'missed-mate', 'mate missed');
  assert(classifyLoss(0, true, true) === 'best' || classifyLoss(0, true, true) === 'missed-mate', 'mate played handled');
});

// 7. UCI helpers
t('uci helpers legal/illegal', () => {
  const start = new Chess().fen();
  assert(isUciLegal(start, 'e2e4'), 'e2e4 legal');
  assert(!isUciLegal(start, 'e2e5'), 'e2e5 illegal');
  assert(uciToSan(start, 'e2e4') === 'e4', 'san e4');
  assert(uciToSan(start, 'xx') === null, 'garbage null');
  const f2 = applyUci(start, 'e2e4');
  assert(f2 && f2.includes(' e3 ') === false && new Chess(f2).turn() === 'b', 'turn flipped after e4');
});

// 8. Modes never change the recommendation
t('modes agree on best move', () => {
  const fen = '4k3/8/8/3q4/2B5/8/8/4K3 w - - 0 1';
  const lines = [line(['c4d5'], 'cp', 850)];
  const heads = (['beginner', 'attack', 'defence', 'advanced'] as CoachMode[]).map(
    (m) => buildExplanation(fen, lines, 'c4d5', m).headline
  );
  for (const h of heads) assert(h.includes('Bxd5'), 'all modes recommend Bxd5: ' + h);
});

// 9. Storage: mistakes rank weaknesses, queue dedupes, attempts track
t('storage profile and queue', () => {
  const s = memoryStore();
  recordMistake(s, 'tactics');
  recordMistake(s, 'tactics');
  recordMistake(s, 'accuracy');
  const rank = weaknessRanking(s);
  assert(rank[0].category === 'tactics', 'tactics weakest first');
  const q1 = enqueueRetry(s, { fen: 'f1', bestUci: 'e2e4', bestSan: 'e4', source: 't', category: 'tactics' });
  const q2 = enqueueRetry(s, { fen: 'f1', bestUci: 'e2e4', bestSan: 'e4', source: 't', category: 'tactics' });
  assert(q1.id === q2.id, 'duplicate retry not added twice');
  assert(getQueue(s).length === 1, 'queue length 1');
  recordAttempt(s, q1.id, true);
  assert(getQueue(s)[0].solved === 1, 'solved tracked');
  const rank2 = weaknessRanking(s);
  assert(rank2.find((r) => r.category === 'tactics')!.solved === 1, 'solved counted in ranking');
});

console.log(`\ncoach: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
