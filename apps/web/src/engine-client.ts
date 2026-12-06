// Minimal typed client for the local Chessmaster engine bridge (127.0.0.1 only).
export interface EngineLine {
  multipv: number;
  depth: number;
  scoreType: 'cp' | 'mate';
  score: number;
  pv: string[];
  raw: string;
}

export interface AnalyzeResult {
  ok: boolean;
  fen: string;
  depth: number;
  multipv: number;
  bestmove: string;
  ponder?: string | null;
  lines: EngineLine[];
  error?: string;
}

const DEFAULT_BASE = 'http://127.0.0.1:28511';

export function getSettings() {
  return {
    base: localStorage.getItem('cm.base') || DEFAULT_BASE,
    token: localStorage.getItem('cm.token') || '',
    depth: Number(localStorage.getItem('cm.depth') || 18),
    multipv: Number(localStorage.getItem('cm.multipv') || 3),
    threads: Number(localStorage.getItem('cm.threads') || 4),
    hash: Number(localStorage.getItem('cm.hash') || 256)
  };
}

export function saveSettings(s: { base: string; token: string; depth: number; multipv: number; threads: number; hash: number }) {
  localStorage.setItem('cm.base', s.base);
  localStorage.setItem('cm.token', s.token);
  localStorage.setItem('cm.depth', String(s.depth));
  localStorage.setItem('cm.multipv', String(s.multipv));
  localStorage.setItem('cm.threads', String(s.threads));
  localStorage.setItem('cm.hash', String(s.hash));
}

export async function checkHealth(base: string): Promise<boolean> {
  try {
    const r = await fetch(`${base}/api/health`);
    return r.ok;
  } catch {
    return false;
  }
}

export async function analyzePosition(fen: string, overrides: Partial<{ depth: number; multipv: number; threads: number; hash: number; movetime: number }> = {}): Promise<AnalyzeResult> {
  const s = getSettings();
  const body = {
    fen,
    depth: overrides.depth ?? s.depth,
    multipv: overrides.multipv ?? s.multipv,
    threads: overrides.threads ?? s.threads,
    hash: overrides.hash ?? s.hash,
    movetime: overrides.movetime ?? 0
  };
  let r: Response;
  try {
    r = await fetch(`${s.base}/api/analyze`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${s.token}`
      },
      body: JSON.stringify(body)
    });
  } catch {
    throw new Error(`Cannot reach the local engine at ${s.base}. Start it with: npm run engine`);
  }
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `Engine error (${r.status})`);
  return data as AnalyzeResult;
}

/** Convert engine centipawns to a 0..1 white-share for the eval bar. */
export function evalToWhiteShare(line?: EngineLine): number {
  if (!line) return 0.5;
  if (line.scoreType === 'mate') {
    return line.score > 0 ? 1 : 0;
  }
  // logistic curve: 150cp ≈ 70%
  return 1 / (1 + Math.exp(-line.score / 150));
}

export function formatScore(line?: EngineLine): string {
  if (!line) return '—';
  if (line.scoreType === 'mate') return line.score > 0 ? `#${line.score}` : `-#${Math.abs(line.score)}`;
  const pawns = line.score / 100;
  return (pawns > 0 ? '+' : '') + pawns.toFixed(2);
}

/** UCI move "e2e4" / "e7e8q" -> { from, to, promotion }. */
export function parseUci(uci: string): { from: string; to: string; promotion?: string } | null {
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci);
  if (!m) return null;
  return { from: m[1], to: m[2], promotion: m[3] };
}
