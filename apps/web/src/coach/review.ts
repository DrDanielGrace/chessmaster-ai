// Phase 3 — mistake classification + PGN review helpers (pure, testable).
// Engine scores are white-relative centipawns; convert to the mover's view.
import { Chess } from 'chess.js';

export type MistakeLabel = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder' | 'missed-mate';

export interface ClassifiedMove {
  ply: number;
  playedSan: string;
  bestSan: string | null;
  lossCp: number;
  label: MistakeLabel;
  hadMateIn: number | null;
}

export const MISTAKE_CATEGORY: Record<Exclude<MistakeLabel, 'best' | 'good'>, string> = {
  inaccuracy: 'accuracy',
  mistake: 'accuracy',
  blunder: 'tactics',
  'missed-mate': 'tactics'
};

export function sideCp(whiteCp: number, turn: 'w' | 'b'): number {
  return turn === 'w' ? whiteCp : -whiteCp;
}

export function lineToWhiteCp(scoreType: 'cp' | 'mate', score: number): number {
  if (scoreType === 'cp') return score;
  // Mate scores dwarf everything: mate for White = huge positive.
  return score > 0 ? 100000 - score * 1000 : -100000 - score * 1000;
}

export function classifyLoss(lossCp: number, hadMate: boolean, playedMate: boolean): MistakeLabel {
  if (hadMate && !playedMate) return 'missed-mate';
  if (lossCp < 50) return lossCp <= 10 ? 'best' : 'good';
  if (lossCp < 150) return 'inaccuracy';
  if (lossCp < 300) return 'mistake';
  return 'blunder';
}

/** Validate a PGN string: returns moves + final FEN, or an error message. */
export function parsePgn(pgn: string): { sans: string[]; finalFen: string; error?: undefined } | { sans: []; finalFen: ''; error: string } {
  try {
    const c = new Chess();
    c.loadPgn(pgn);
    return { sans: c.history(), finalFen: c.fen() };
  } catch (e) {
    return { sans: [], finalFen: '', error: `Could not read that PGN: ${String((e as Error).message || e)}` };
  }
}

/** FEN after N plies of a SAN list (for jumping to positions). */
export function fenAfterPlies(sans: string[], plies: number): string {
  const c = new Chess();
  for (let i = 0; i < Math.min(plies, sans.length); i++) c.move(sans[i]);
  return c.fen();
}
