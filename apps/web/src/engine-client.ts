// Typed engine client: Local Turbo bridge (native Stockfish 19 on
// 127.0.0.1) OR the bundled zero-install Stockfish WASM — identical
// AnalyzeResult/EngineLine shapes either way.
import { analyzeWithBrowserWasm } from './wasm-engine';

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

export type EngineMode = 'auto' | 'browser' | 'turbo';
export type EngineKind = 'turbo' | 'browser';

export interface EngineSettings {
  base: string;
  token: string;
  depth: number;
  multipv: number;
  threads: number;
  hash: number;
  engineMode: EngineMode;
}

const DEFAULT_BASE = 'http://127.0.0.1:28511';
const HEALTH_TIMEOUT_MS = 400;

// localStorage is absent in Node test runs — fall back to a memory shim.
const mem = new Map<string, string>();
function lsGet(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
  } catch { /* private mode */ }
  return mem.has(key) ? mem.get(key)! : null;
}
function lsSet(key: string, value: string) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
      return;
    }
  } catch { /* private mode */ }
  mem.set(key, value);
}

function normalizeEngineMode(raw: string | null): EngineMode {
  return raw === 'browser' || raw === 'turbo' ? raw : 'auto';
}

export function getSettings(): EngineSettings {
  return {
    base: lsGet('cm.base') || DEFAULT_BASE,
    token: lsGet('cm.token') || '',
    depth: Number(lsGet('cm.depth') || 18),
    multipv: Number(lsGet('cm.multipv') || 3),
    threads: Number(lsGet('cm.threads') || 4),
    hash: Number(lsGet('cm.hash') || 256),
    engineMode: normalizeEngineMode(lsGet('cm.engineMode'))
  };
}

export function saveSettings(s: EngineSettings) {
  lsSet('cm.base', s.base);
  lsSet('cm.token', s.token);
  lsSet('cm.depth', String(s.depth));
  lsSet('cm.multipv', String(s.multipv));
  lsSet('cm.threads', String(s.threads));
  lsSet('cm.hash', String(s.hash));
  lsSet('cm.engineMode', s.engineMode);
}

async function timedFetch(url: string, timeoutMs: number, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

export async function checkHealth(base: string, timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> {
  try {
    const r = await timedFetch(`${base}/api/health`, timeoutMs);
    return r.ok;
  } catch {
    return false;
  }
}

/** Turbo health AND bearer auth must both pass before we trust it. */
async function turboUsable(base: string, token: string): Promise<boolean> {
  if (!(await checkHealth(base))) return false;
  try {
    const r = await timedFetch(`${base}/api/engine-info`, HEALTH_TIMEOUT_MS, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return r.ok;
  } catch {
    return false;
  }
}

let lastKind: EngineKind | null = null;

/** Which backend won the last analyzePosition call. */
export function getLastEngineKind(): EngineKind | null {
  return lastKind;
}

/**
 * Decide which backend serves analysis right now.
 * 'browser' → always WASM, 'turbo' → always the local bridge,
 * 'auto'    → Turbo when reachable+authorized, else WASM silently.
 */
export async function resolveEngineBackend(
  settings: EngineSettings = getSettings()
): Promise<EngineKind> {
  if (settings.engineMode === 'browser') return 'browser';
  if (settings.engineMode === 'turbo') return 'turbo';
  return (await turboUsable(settings.base, settings.token)) ? 'turbo' : 'browser';
}

export interface AnalyzeOverrides {
  depth?: number;
  multipv?: number;
  threads?: number;
  hash?: number;
  movetime?: number;
}

async function analyzeViaTurbo(
  fen: string,
  s: EngineSettings,
  overrides: AnalyzeOverrides
): Promise<AnalyzeResult> {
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

export async function analyzePosition(
  fen: string,
  overrides: AnalyzeOverrides = {}
): Promise<AnalyzeResult> {
  const s = getSettings();
  const kind = await resolveEngineBackend(s);

  if (kind === 'turbo') {
    try {
      const res = await analyzeViaTurbo(fen, s, overrides);
      lastKind = 'turbo';
      return res;
    } catch (e) {
      // In explicit Turbo mode surface the failure; in auto mode the
      // browser WASM takes over seamlessly — no error banner.
      if (s.engineMode === 'turbo') throw e;
    }
  }

  lastKind = 'browser';
  return analyzeWithBrowserWasm(fen, {
    depth: overrides.depth ?? s.depth,
    multipv: overrides.multipv ?? s.multipv,
    movetime: overrides.movetime ?? 0
  });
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
