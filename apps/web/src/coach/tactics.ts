// Phase 2 — grounded position facts. Every claim derives from chess.js legal
// moves and board state. No engine scores here, no guessing.
import { Chess, Move, Square } from 'chess.js';

export const PIECE_VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export const PIECE_NAME: Record<string, string> = {
  p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king'
};

export interface CaptureIdea {
  san: string;
  from: string;
  to: string;
  captured?: string;
  victimValue: number;
  givesCheck: boolean;
}

export interface HangingPiece {
  square: string;
  piece: string;
  color: 'w' | 'b';
  value: number;
  attackers: number;
  defenders: number;
  undefended: boolean;
}

export interface PositionFacts {
  fen: string;
  turn: 'w' | 'b';
  inCheck: boolean;
  isMate: boolean;
  isStalemate: boolean;
  isDraw: boolean;
  legalSans: string[];
  myChecks: CaptureIdea[];      // my legal moves giving check
  myCaptures: CaptureIdea[];    // my legal captures, most valuable first
  myHanging: HangingPiece[];    // MY pieces the opponent could win
  oppHanging: HangingPiece[];   // OPPONENT pieces I could win
  oppChecksAgainstMe: CaptureIdea[]; // opponent checks available right now
  kingSquare: string | null;
  pawnShield: number;           // own pawns on the 3 files around my king, one rank ahead
  centreControl: string[];      // of e4,d4,e5,d5 — squares I attack
  undevelopedMinors: number;    // knights/bishops still on their starting squares
}

function toCaptureIdea(m: Move): CaptureIdea {
  return {
    san: m.san,
    from: m.from,
    to: m.to,
    captured: m.captured,
    victimValue: m.captured ? (PIECE_VALUE[m.captured] ?? 0) : 0,
    givesCheck: m.san.includes('+')
  };
}

export function findHanging(chess: Chess, color: 'w' | 'b'): HangingPiece[] {
  const out: HangingPiece[] = [];
  const enemy = color === 'w' ? 'b' : 'w';
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== color || cell.type === 'k') continue;
      let attackers = 0;
      let defenders = 0;
      try {
        attackers = chess.attackers(cell.square as Square, enemy).length;
      } catch { attackers = 0; }
      if (attackers === 0) continue;
      try {
        defenders = chess.attackers(cell.square as Square, color).length;
      } catch { defenders = 0; }
      if (defenders === 0 || attackers > defenders) {
        out.push({
          square: cell.square,
          piece: cell.type,
          color,
          value: PIECE_VALUE[cell.type] ?? 0,
          attackers,
          defenders,
          undefended: defenders === 0
        });
      }
    }
  }
  return out.sort((a, b) => b.value - a.value);
}

export function computeFacts(chess: Chess): PositionFacts {
  const turn = chess.turn();
  const opp = turn === 'w' ? 'b' : 'w';
  const moves = chess.moves({ verbose: true });
  const isCheckSan = (san: string) => san.includes('+') || san.includes('#');
  const myChecks = moves.filter((m) => isCheckSan(m.san)).map(toCaptureIdea);
  const myCaptures = moves
    .filter((m) => m.captured)
    .map(toCaptureIdea)
    .sort((a, b) => b.victimValue - a.victimValue);

  // Opponent ideas: compute from their perspective on a cloned board is
  // expensive; instead filter MY move list is wrong side. Use a null-move
  // style trick: temporarily flip via a clone with swapped turn is not legal
  // in chess.js, so generate opponent moves by playing a null placeholder:
  // we inspect opponent captures by scanning my position for pieces THEY
  // attack (oppHanging covers winnings) and checks via move gen on clone
  // after a reversible dummy? Simplest honest approach: clone, and for each
  // opponent piece-square pair skip — instead compute opponent checks by
  // generating all legal moves is side-dependent. So: load the same FEN but
  // with the turn flipped ONLY for move generation of checks/captures, and
  // clearly label these as "if the opponent were to move" ideas.
  const fen = chess.fen();
  const parts = fen.split(' ');
  const flippedFen = [...parts];
  flippedFen[1] = opp;
  // After flipping the turn the position may be illegal (side not to move in
  // check); guard everything in try/catch and treat failures as "unknown".
  let oppChecksAgainstMe: CaptureIdea[] = [];
  try {
    const flipped = new Chess(flippedFen.join(' '));
    oppChecksAgainstMe = flipped
      .moves({ verbose: true })
      .filter((m) => m.color === opp && (m.san.includes('+') || m.san.includes('#')))
      .map(toCaptureIdea)
      .slice(0, 5);
  } catch { oppChecksAgainstMe = []; }

  const kingSquare = findKing(chess, turn);
  const pawnShield = kingSquare ? countPawnShield(chess, turn, kingSquare) : 0;
  const centreControl = ['e4', 'd4', 'e5', 'd5'].filter((sq) => {
    try { return chess.attackers(sq as Square, turn).length > 0; } catch { return false; }
  });
  const undevelopedMinors = countUndeveloped(chess, turn);

  return {
    fen,
    turn,
    inCheck: chess.inCheck(),
    isMate: chess.isCheckmate(),
    isStalemate: chess.isStalemate(),
    isDraw: chess.isDraw(),
    legalSans: moves.map((m) => m.san),
    myChecks,
    myCaptures,
    myHanging: findHanging(chess, turn),
    oppHanging: findHanging(chess, opp),
    oppChecksAgainstMe,
    kingSquare,
    pawnShield,
    centreControl,
    undevelopedMinors
  };
}

function findKing(chess: Chess, color: 'w' | 'b'): string | null {
  for (const row of chess.board())
    for (const cell of row)
      if (cell && cell.type === 'k' && cell.color === color) return cell.square;
  return null;
}

function countPawnShield(chess: Chess, color: 'w' | 'b', kingSq: string): number {
  const kf = kingSq.charCodeAt(0) - 97;
  const kr = Number(kingSq[1]);
  const shieldRank = color === 'w' ? kr + 1 : kr - 1;
  let n = 0;
  for (let f = kf - 1; f <= kf + 1; f++) {
    if (f < 0 || f > 7) continue;
    const sq = String.fromCharCode(97 + f) + shieldRank;
    try {
      const p = chess.get(sq as Square);
      if (p && p.type === 'p' && p.color === color) n++;
    } catch { /* off-board */ }
  }
  return n;
}

function countUndeveloped(chess: Chess, color: 'w' | 'b'): number {
  const home: string[] = color === 'w'
    ? ['b1', 'g1', 'c1', 'f1'] : ['b8', 'g8', 'c8', 'f8'];
  let n = 0;
  for (const sq of home) {
    try {
      const p = chess.get(sq as Square);
      if (p && p.color === color && (p.type === 'n' || p.type === 'b')) n++;
    } catch { /* ignore */ }
  }
  return n;
}

/** Verify a UCI move is legal in the given FEN (grounding gate for arrows). */
export function isUciLegal(fen: string, uci: string): boolean {
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci);
  if (!m) return false;
  try {
    const c = new Chess(fen);
    const piece = c.get(m[1] as Square);
    const isPromo = piece?.type === 'p' && (m[2][1] === '8' || m[2][1] === '1');
    const mv = c.move({ from: m[1], to: m[2], promotion: m[3] || (isPromo ? 'q' : undefined) });
    return !!mv;
  } catch { return false; }
}

/** Convert UCI to SAN in context (null if illegal). */
export function uciToSan(fen: string, uci: string): string | null {
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci);
  if (!m) return null;
  try {
    const c = new Chess(fen);
    const piece = c.get(m[1] as Square);
    const isPromo = piece?.type === 'p' && (m[2][1] === '8' || m[2][1] === '1');
    const mv = c.move({ from: m[1], to: m[2], promotion: m[3] || (isPromo ? 'q' : undefined) });
    return mv ? mv.san : null;
  } catch { return null; }
}

/** Apply a UCI move to a FEN, returning the new FEN (null if illegal). */
export function applyUci(fen: string, uci: string): string | null {
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci);
  if (!m) return null;
  try {
    const c = new Chess(fen);
    const piece = c.get(m[1] as Square);
    const isPromo = piece?.type === 'p' && (m[2][1] === '8' || m[2][1] === '1');
    const mv = c.move({ from: m[1], to: m[2], promotion: m[3] || (isPromo ? 'q' : undefined) });
    return mv ? c.fen() : null;
  } catch { return null; }
}
