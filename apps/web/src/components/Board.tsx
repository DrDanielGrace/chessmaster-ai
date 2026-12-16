import type { Square } from 'chess.js';

export interface Arrow {
  from: string;
  to: string;
  color: string;
  width?: number;
  dashed?: boolean;
}

const GLYPHS: Record<string, { w: string; b: string }> = {
  k: { w: '♚', b: '♚' },
  q: { w: '♛', b: '♛' },
  r: { w: '♜', b: '♜' },
  b: { w: '♝', b: '♝' },
  n: { w: '♞', b: '♞' },
  p: { w: '♟', b: '♟' }
};

export function sqToXY(sq: string, orientation: 'w' | 'b'): { x: number; y: number } {
  const f = sq.charCodeAt(0) - 97;
  const r = Number(sq[1]) - 1;
  const col = orientation === 'w' ? f : 7 - f;
  const row = orientation === 'w' ? 7 - r : r;
  return { x: col, y: row };
}

export function xyToSq(col: number, row: number, orientation: 'w' | 'b'): string {
  const f = orientation === 'w' ? col : 7 - col;
  const r = orientation === 'w' ? 7 - row : row;
  return String.fromCharCode(97 + f) + (r + 1);
}

function arrowId(color: string) {
  return 'ah-' + color.replace('#', '');
}

export default function Board(props: {
  pieces: ({ square: Square; type: string; color: string } | null)[][];
  orientation: 'w' | 'b';
  selected: string | null;
  legalTargets: string[];
  arrows: Arrow[];
  highlights: string[];
  interactive: boolean;
  onSquare: (sq: string) => void;
}) {
  const S = 100;
  const arrowColors = Array.from(new Set(props.arrows.map((a) => a.color)));
  const center = (sq: string) => {
    const { x, y } = sqToXY(sq, props.orientation);
    return { cx: x * S + S / 2, cy: y * S + S / 2 };
  };
  return (
    <svg viewBox={`0 0 ${8 * S} ${8 * S}`} role="application" aria-label="Chessboard">
      <defs>
        {arrowColors.map((c) => (
          <marker key={c} id={arrowId(c)} markerWidth="4" markerHeight="4" refX="2.6" refY="2" orient="auto">
            <path d="M0,0 L4,2 L0,4 Z" fill={c} />
          </marker>
        ))}
      </defs>
      {Array.from({ length: 8 }, (_, row) =>
        Array.from({ length: 8 }, (_, col) => {
          const sq = xyToSq(col, row, props.orientation);
          const isLight = (col + row) % 2 === 1;
          const isSel = props.selected === sq;
          const isTarget = props.legalTargets.includes(sq);
          const isHl = props.highlights.includes(sq);
          return (
            <g key={sq} onClick={() => props.interactive && props.onSquare(sq)} style={{ cursor: props.interactive ? 'pointer' : 'default' }}>
              <rect
                x={col * S}
                y={row * S}
                width={S}
                height={S}
                fill={isSel ? '#93ADFF' : isLight ? '#EDE3CF' : '#9E7B5A'}
                stroke={isHl ? '#e6c619' : 'none'}
                strokeWidth={isHl ? 8 : 0}
              />
              {isTarget && (
                <circle cx={col * S + S / 2} cy={row * S + S / 2} r={S * 0.16} fill="rgba(20,60,20,0.45)" />
              )}
              <PieceAtSquare sq={sq} pieces={props.pieces} orientation={props.orientation} />
              {col === 0 && (
                <text x={col * S + 8} y={row * S + 26} fontSize={24} fill={isLight ? '#9E7B5A' : '#EDE3CF'} opacity={0.95} pointerEvents="none">
                  {sq[1]}
                </text>
              )}
              {row === 7 && (
                <text x={col * S + S - 22} y={row * S + S - 8} fontSize={24} fill={isLight ? '#9E7B5A' : '#EDE3CF'} opacity={0.95} pointerEvents="none">
                  {sq[0]}
                </text>
              )}
            </g>
          );
        })
      )}
      {props.arrows.map((a, i) => {
        const p1 = center(a.from);
        const p2 = center(a.to);
        const dx = p2.cx - p1.cx;
        const dy = p2.cy - p1.cy;
        const len = Math.hypot(dx, dy) || 1;
        const shorten = 34;
        const x2 = p2.cx - (dx / len) * shorten;
        const y2 = p2.cy - (dy / len) * shorten;
        return (
          <line
            key={i}
            x1={p1.cx}
            y1={p1.cy}
            x2={x2}
            y2={y2}
            stroke={a.color}
            strokeWidth={(a.width || 2) * 10}
            strokeLinecap="round"
            opacity={0.85}
            strokeDasharray={a.dashed ? '18 12' : undefined}
            markerEnd={`url(#${arrowId(a.color)})`}
            pointerEvents="none"
          />
        );
      })}
    </svg>
  );
}

function PieceAtSquare(props: { sq: string; pieces: ({ square: Square; type: string; color: string } | null)[][]; orientation: 'w' | 'b' }) {
  for (const row of props.pieces) {
    for (const cell of row) {
      if (cell && cell.square === props.sq) {
        const g = GLYPHS[cell.type];
        const glyph = cell.color === 'w' ? g.w : g.b;
        const { x, y } = sqToXY(props.sq, props.orientation);
        return (
          <text
            x={x * 100 + 50}
            y={y * 100 + 50}
            dy="0.35em"
            textAnchor="middle"
            fontSize={80}
            pointerEvents="none"
            fill={cell.color === 'w' ? '#ffffff' : '#1a1a1a'}
            stroke={cell.color === 'w' ? '#333333' : '#e8e3d9'}
            strokeWidth={2.5}
            style={{ userSelect: 'none' }}
          >
            {glyph}
          </text>
        );
      }
    }
  }
  return null;
}
