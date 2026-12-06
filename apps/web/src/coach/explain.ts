// Phase 2 — explanation system. Converts engine lines + grounded facts into
// natural UK English. Rules:
//  - every tactical claim is checked against legal moves / board state;
//  - referenced moves must be legal (returned in referencedSans for testing);
//  - if the engine's idea is unclear, say so — never invent reasons;
//  - coaching mode changes emphasis and wording only, never the recommendation.
import { Chess, Square } from 'chess.js';
import type { EngineLine } from '../engine-client';
import { formatScore } from '../engine-client';
import {
  PIECE_NAME,
  applyUci,
  computeFacts,
  uciToSan,
  type PositionFacts
} from './tactics';

export type CoachMode = 'beginner' | 'attack' | 'defence' | 'advanced';

export const MODE_INFO: Record<CoachMode, { title: string; blurb: string }> = {
  beginner: { title: 'Beginner Coach', blurb: 'Simple words, one idea at a time.' },
  attack: { title: 'Attack Coach', blurb: 'Threats, checks and initiative first.' },
  defence: { title: 'Defence Coach', blurb: 'King safety and hanging pieces first.' },
  advanced: { title: 'Advanced Strategy Coach', blurb: 'Full detail: scores, alternatives, plans.' }
};

export interface Explanation {
  headline: string;
  bullets: string[];
  referencedSans: string[];
  unclear: boolean;
}

function sanRef(facts: PositionFacts, san: string, refs: string[]): string {
  if (facts.legalSans.includes(san) && !refs.includes(san)) refs.push(san);
  return san;
}

export function buildExplanation(
  fen: string,
  lines: EngineLine[],
  bestmoveUci: string,
  mode: CoachMode
): Explanation {
  const refs: string[] = [];
  const chess = new Chess(fen);
  const facts = computeFacts(chess);
  const line1 = lines[0];
  const bestSan = uciToSan(fen, bestmoveUci) ?? bestmoveUci;
  if (bestSan && facts.legalSans.includes(bestSan)) refs.push(bestSan);
  const score = line1 ? formatScore(line1) : 'unknown';
  const mover = facts.turn === 'w' ? 'White' : 'Black';

  const headline = line1
    ? `${mover} to play. Stockfish recommends ${bestSan} (${score}).`
    : `${mover} to play. Stockfish suggests ${bestSan}, but no score was returned.`;

  const bullets: string[] = [];
  let unclear = false;

  // --- Verify what the best move actually does on a cloned board ---
  let afterSan: string | null = null;
  let givesCheck = false;
  let capturedName: string | null = null;
  let isCastle = false;
  let isPromo = false;
  let defendsSomething = false;
  let takesCentre = false;
  try {
    const clone = new Chess(fen);
    const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(bestmoveUci);
    if (m) {
      const piece = clone.get(m[1] as Square);
      const promo = piece?.type === 'p' && (m[2][1] === '8' || m[2][1] === '1');
      const mv = clone.move({ from: m[1], to: m[2], promotion: m[3] || (promo ? 'q' : undefined) });
      if (mv) {
        afterSan = mv.san;
        givesCheck = mv.san.includes('#')
          ? true
          : mv.san.includes('+');
        if (mv.captured) capturedName = PIECE_NAME[mv.captured] ?? mv.captured;
        isCastle = mv.flags.includes('k') || mv.flags.includes('q');
        isPromo = !!mv.promotion;
        takesCentre = ['e4', 'd4', 'e5', 'd5'].includes(mv.to);
        // Does it defend a piece of mine that was hanging?
        for (const h of facts.myHanging) {
          try {
            if (clone.attackers(h.square as Square, facts.turn).length > 0) {
              defendsSomething = true;
              break;
            }
          } catch { /* ignore */ }
        }
      }
    }
  } catch { /* leave flags false */ }

  const isMateScore = line1?.scoreType === 'mate';
  const mateIn = isMateScore ? Math.abs(line1?.score ?? 0) : null;

  // --- Mode-aware ordering: defence/attack/beginner emphasise different facts ---
  const pushDefence = () => {
    if (facts.inCheck) bullets.push(`You are in check, so this move gets the king out of danger. It is the engine's defensive resource, not an attacking choice.`);
    if (facts.myHanging.length > 0) {
      const h = facts.myHanging[0];
      const san = bestSan;
      void san;
      bullets.push(
        defendsSomething
          ? `It helps a loose piece: your ${PIECE_NAME[h.piece]} on ${h.square} was ${h.undefended ? 'undefended' : 'not defended enough'}, and after ${bestSan} it has cover.`
          : `Watch your ${PIECE_NAME[facts.myHanging[0].piece]} on ${facts.myHanging[0].square}: it is ${facts.myHanging[0].undefended ? 'undefended' : 'under-defended'} and ${bestSan} does not directly guard it, so stay alert.`
      );
    }
    if (facts.oppChecksAgainstMe.length > 0) {
      const c = facts.oppChecksAgainstMe[0];
      bullets.push(`If your opponent were to move, ${sanRef(facts, c.san, refs)} would be a check — keep that reply in mind.`);
    }
    if (facts.pawnShield <= 1 && facts.kingSquare) {
      bullets.push(`Your king on ${facts.kingSquare} has a thin pawn shield. Castling or keeping pawns nearby is worth considering in the coming moves.`);
    }
  };

  const pushAttack = () => {
    if (afterSan?.includes('#')) {
      bullets.push(`${bestSan} is checkmate — the game ends.`);
    } else if (isMateScore && mateIn !== null && (line1?.score ?? 0) > 0) {
      bullets.push(`${bestSan} starts a forced mating attack (mate in ${mateIn}). Every reply has been calculated — follow the line on the board.`);
    } else if (givesCheck) {
      bullets.push(`${bestSan} gives check, forcing the opponent to react instead of carrying out their own plan.`);
    }
    if (capturedName) {
      const cap = facts.myCaptures.find((c) => c.san === afterSan);
      bullets.push(
        `${bestSan} wins the ${capturedName}${cap ? ` on ${cap.to}` : ''}. Material gained is permanent — that is the core of the move.`
      );
    } else if (facts.oppHanging.length > 0 && !givesCheck) {
      const h = facts.oppHanging[0];
      bullets.push(`Their ${PIECE_NAME[h.piece]} on ${h.square} is loose. ${bestSan} may be preparing to take it — check the continuation line below.`);
    }
  };

  const pushStrategy = () => {
    if (isCastle) bullets.push(`${bestSan} castles: the king runs to safety and the rook joins the game in one move.`);
    if (isPromo) bullets.push(`${bestSan} promotes the pawn — a new queen decisively changes the material balance.`);
    if (takesCentre && !capturedName && !givesCheck) {
      bullets.push(`${bestSan} takes central space, which gives your pieces more room and targets.`);
    }
    if (facts.undevelopedMinors > 0 && mode !== 'beginner') {
      bullets.push(`You still have ${facts.undevelopedMinors} minor piece(s) on their starting squares — developing them should stay on your to-do list.`);
    }
    if (facts.centreControl.length >= 3 && mode === 'advanced') {
      bullets.push(`You attack ${facts.centreControl.length} of the 4 central squares (${facts.centreControl.join(', ')}) — a healthy grip on the centre.`);
    }
  };

  if (mode === 'defence') { pushDefence(); pushAttack(); pushStrategy(); }
  else if (mode === 'attack') { pushAttack(); pushDefence(); pushStrategy(); }
  else if (mode === 'advanced') { pushAttack(); pushDefence(); pushStrategy(); }
  else { // beginner: at most two simplest ideas
    if (afterSan?.includes('#')) bullets.push(`${bestSan} is checkmate — well played, the game is won.`);
    else if (givesCheck) bullets.push(`${bestSan} gives check. Checking is powerful because your opponent must respond to it.`);
    else if (capturedName) bullets.push(`${bestSan} captures their ${capturedName}. Winning pieces for free is the fastest way to win games.`);
    else if (facts.inCheck) bullets.push(`${bestSan} gets you out of check. Safety first — then you can attack.`);
    else if (isCastle) bullets.push(`${bestSan} castles, making your king safe.`);
    else { unclear = true; }
  }

  if (bullets.length === 0) {
    unclear = true;
    bullets.push(
      `The engine favours ${bestSan} (${score}), but no forced tactic, capture or check was found behind it at this depth. ` +
      `It is likely a quiet positional improvement. Play the continuation on the board to see the idea — and treat this advice with caution.`
    );
  }

  // Alternatives (advanced gets more; always honest that these are options, not predictions)
  if ((mode === 'advanced' || mode === 'attack' || mode === 'defence') && lines.length > 1) {
    const alt = lines[1];
    const altSan = uciToSan(fen, alt.pv[0]);
    if (altSan && facts.legalSans.includes(altSan)) {
      refs.push(altSan);
      bullets.push(`A reasonable alternative is ${altSan} (${formatScore(alt)}), but it scores worse — the opponent gets more counterplay.`);
    }
  }

  if (mode === 'beginner' && bullets.length > 2) {
    return { headline, bullets: bullets.slice(0, 2), referencedSans: refs, unclear };
  }
  return { headline, bullets, referencedSans: refs, unclear };
}

/** One-line honest summary of what a continuation achieves (score-based). */
export function describeContinuation(scoreType: 'cp' | 'mate', score: number, depth: number): string {
  if (scoreType === 'mate') {
    return score > 0
      ? `forces checkmate in ${score} — the game is decided if both sides follow this path`
      : `walks into mate in ${Math.abs(score)} for the opponent — avoid this path`;
  }
  const pawns = Math.abs(score) / 100;
  if (pawns < 0.4) return `keeps things roughly level (within half a pawn at depth ${depth}) — no forced advantage here`;
  if (pawns < 1.5) return `builds a useful edge of about ${pawns.toFixed(1)} pawns`;
  return `wins a near-decisive ${pawns.toFixed(1)}-pawn advantage`;
}

export { applyUci };
