// Zero-install browser engine: Stockfish 19 lite (single-threaded WASM)
// running inside a Web Worker over the standard UCI protocol.
//
// Score convention is identical to packages/engine/server.mjs: raw UCI
// `score cp|mate N` values are passed through verbatim (side-to-move
// centipawns), and the deepest info line per MultiPV index is kept.
import type { AnalyzeResult, EngineLine } from './engine-client';

export interface ParsedUciInfo {
  multipv: number;
  depth: number;
  scoreType: 'cp' | 'mate';
  score: number;
  pv: string[];
  raw: string;
}

/** Same parsing rules as packages/engine/server.mjs (analyze onLine). */
export function parseUciInfoLine(line: string): ParsedUciInfo | null {
  if (!line.startsWith('info ') || !line.includes(' pv ')) return null;
  const m = line.match(/multipv (\d+)/);
  const idx = m ? Number(m[1]) : 1;
  const scoreM = line.match(/score (cp|mate) (-?\d+)/);
  const depthM = line.match(/depth (\d+)/);
  const pvM = line.match(/ pv (.+)$/);
  if (!pvM) return null;
  return {
    multipv: idx,
    depth: depthM ? Number(depthM[1]) : 0,
    scoreType: scoreM ? (scoreM[1] as 'cp' | 'mate') : 'cp',
    score: scoreM ? Number(scoreM[2]) : 0,
    pv: pvM[1].trim().split(/\s+/),
    raw: line
  };
}

/**
 * Collapse latest info lines per MultiPV index into the EngineLine[] shape
 * emitted by server.mjs — indices 1..5 ascending, nulls dropped.
 */
export function normalizeAnalyzeLines(
  byMultipv: Map<number, ParsedUciInfo | null>
): EngineLine[] {
  const out: EngineLine[] = [];
  for (let i = 1; i <= 5; i++) {
    const l = byMultipv.get(i);
    if (l) {
      out.push({
        multipv: l.multipv,
        depth: l.depth,
        scoreType: l.scoreType,
        score: l.score,
        pv: l.pv,
        raw: l.raw
      });
    }
  }
  return out;
}

// ---- Web Worker wrapper ----

const WORKER_PATH = 'engine/stockfish-19-lite-single.js';
const WASM_MAX_DEPTH = 14;
const DEFAULT_WASM_DEPTH = 12;
const HANDSHAKE_TIMEOUT_MS = 15_000;
const ANALYSIS_TIMEOUT_MS = 60_000;

export interface WasmAnalyzeOptions {
  depth?: number;
  multipv?: number;
  movetime?: number;
}

interface WorkerLike {
  postMessage(msg: string): void;
  terminate(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: { message?: string }) => void) | null;
}

function workerUrl(): string {
  const base =
    (typeof import.meta !== 'undefined' &&
      (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL) ||
    '/';
  return `${base.replace(/\/?$/, '/')}${WORKER_PATH}`;
}

function createWorker(): WorkerLike {
  if (typeof Worker === 'undefined') {
    throw new Error('Browser WASM engine requires Web Worker support.');
  }
  return new Worker(workerUrl()) as unknown as WorkerLike;
}

/**
 * One persistent Stockfish WASM worker with serialized analyses —
 * the same contract as the local Turbo bridge (one request at a time).
 */
class BrowserEngine {
  private worker: WorkerLike | null = null;
  private ready: Promise<void> | null = null;
  private tail: Promise<void> = Promise.resolve();
  private lineHandlers: ((line: string) => boolean | void)[] = [];

  private ensure(): Promise<WorkerLike> {
    if (this.worker) return Promise.resolve(this.worker);
    const w = createWorker();
    w.onmessage = (ev) => {
      const line = ev.data;
      if (typeof line !== 'string' || !line) return;
      // Hand each line to listeners until one consumes it.
      const handler = this.lineHandlers[0];
      if (handler) handler(line);
    };
    w.onerror = (ev) => {
      this.dispose();
      this.lastError = new Error(ev?.message || 'Stockfish WASM worker error');
    };
    this.worker = w;
    return this.readySession().then(() => w);
  }

  private lastError: Error | null = null;

  private onLine(handler: (line: string) => boolean | void): () => void {
    this.lineHandlers.push(handler);
    return () => {
      this.lineHandlers = this.lineHandlers.filter((h) => h !== handler);
    };
  }

  private waitForLine(
    predicate: (line: string) => boolean,
    timeoutMs: number
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error('Stockfish WASM timeout'));
      }, timeoutMs);
      const off = this.onLine((line) => {
        if (predicate(line)) {
          clearTimeout(timer);
          off();
          resolve(line);
          return true;
        }
        return false;
      });
    });
  }

  private readySession(): Promise<void> {
    if (this.ready) return this.ready;
    const w = this.worker!;
    this.ready = (async () => {
      w.postMessage('uci');
      await this.waitForLine((l) => l === 'uciok', HANDSHAKE_TIMEOUT_MS);
      w.postMessage('isready');
      await this.waitForLine((l) => l === 'readyok', HANDSHAKE_TIMEOUT_MS);
    })().catch((e) => {
      this.dispose();
      throw e;
    });
    return this.ready;
  }

  private dispose() {
    try {
      this.worker?.terminate();
    } catch { /* already gone */ }
    this.worker = null;
    this.ready = null;
    this.lineHandlers = [];
  }

  /** Serialized: each analyze call waits for the previous one. */
  analyze(fen: string, opts: WasmAnalyzeOptions): Promise<AnalyzeResult> {
    const run = this.tail.then(() => this.analyzeNow(fen, opts));
    this.tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async analyzeNow(fen: string, opts: WasmAnalyzeOptions): Promise<AnalyzeResult> {
    if (this.lastError) {
      const e = this.lastError;
      this.lastError = null;
      throw e;
    }
    const w = await this.ensure();
    const depth = Math.min(Math.max(1, opts.depth ?? DEFAULT_WASM_DEPTH), WASM_MAX_DEPTH);
    const multipv = Math.min(5, Math.max(1, opts.multipv ?? 3));
    const movetime = Math.max(0, opts.movetime ?? 0);

    w.postMessage(`setoption name MultiPV value ${multipv}`);
    w.postMessage('isready');
    await this.waitForLine((l) => l === 'readyok', HANDSHAKE_TIMEOUT_MS);
    w.postMessage('ucinewgame');
    w.postMessage(
      fen === 'startpos' ? 'position startpos' : `position fen ${fen}`
    );

    return new Promise<AnalyzeResult>((resolve, reject) => {
      const byMultipv = new Map<number, ParsedUciInfo | null>();
      for (let i = 1; i <= 5; i++) byMultipv.set(i, null);
      let lastDepth = 0;

      const timer = setTimeout(() => {
        // Ask the engine for its best answer so far instead of abandoning.
        w.postMessage('stop');
      }, ANALYSIS_TIMEOUT_MS);

      const off = this.onLine((line) => {
        const info = parseUciInfoLine(line);
        if (info) {
          lastDepth = Math.max(lastDepth, info.depth);
          byMultipv.set(info.multipv, info);
          return false; // keep listening
        }
        if (line.startsWith('bestmove')) {
          clearTimeout(timer);
          off();
          const parts = line.split(/\s+/);
          resolve({
            ok: true,
            fen,
            depth: lastDepth || depth,
            multipv,
            bestmove: parts[1] || '(none)',
            ponder: parts[3] || null,
            lines: normalizeAnalyzeLines(byMultipv)
          });
          return true;
        }
        return false;
      });
      w.postMessage(movetime > 0 ? `go movetime ${movetime}` : `go depth ${depth}`);
    });
  }
}

const shared = new BrowserEngine();

/**
 * Analyse a position with the bundled Stockfish 19 WASM build.
 * Depth is capped at 14 to stay responsive in a single-threaded worker.
 */
export function analyzeWithBrowserWasm(
  fen: string,
  opts: WasmAnalyzeOptions = {}
): Promise<AnalyzeResult> {
  return shared.analyze(fen, opts);
}
