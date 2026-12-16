import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess, Square } from 'chess.js';
import Board, { type Arrow } from './components/Board';
import ReviewPanel from './components/ReviewPanel';
import TrainingPanel from './components/TrainingPanel';
import {
  analyzePosition,
  checkHealth,
  evalToWhiteShare,
  formatScore,
  getLastEngineKind,
  getSettings,
  parseUci,
  saveSettings,
  type AnalyzeResult,
  type EngineKind,
  type EngineMode
} from './engine-client';
import { PIECE_VALUE, applyUci, computeFacts, isUciLegal, uciToSan } from './coach/tactics';
import { MODE_INFO, buildExplanation, describeContinuation, type CoachMode, type Explanation } from './coach/explain';
import { lineToWhiteCp, sideCp } from './coach/review';
import {
  enqueueRetry,
  getMode,
  recordAttempt,
  getQueue,
  saveGame,
  setMode as persistMode,
  type JsonStore
} from './coach/storage';

const lsStore: JsonStore = {
  getItem: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } }
};

interface Reply {
  candidateUci: string;
  candidateSan: string;
  replyUci: string | null;
  replySan: string | null;
  replyDepth: number;
  achieves: string;
  continuationSans: string[];
  engine: boolean;
}

interface RetryState {
  bestUci: string;
  bestSan: string;
  source: string;
}

export default function App() {
  const chessRef = useRef(new Chess());
  const savedPgns = useRef(new Set<string>());
  const [tab, setTab] = useState<'practice' | 'review' | 'training'>('practice');
  const [fen, setFen] = useState(chessRef.current.fen());
  const [selected, setSelected] = useState<string | null>(null);
  const [orientation, setOrientation] = useState<'w' | 'b'>('w');
  const [arrows, setArrows] = useState<Arrow[]>([]);
  const [highlights, setHighlights] = useState<string[]>([]);
  const [showArrows, setShowArrows] = useState(true);
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [explanation, setExplanation] = useState<Explanation | null>(null);
  const [replies, setReplies] = useState<Reply[]>([]);
  const [repliesLoading, setRepliesLoading] = useState(false);
  const [threats, setThreats] = useState<string[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [status, setStatus] = useState('Ready. Click a piece, then a highlighted square.');
  const [statusKind, setStatusKind] = useState<'info' | 'good' | 'bad'>('info');
  const [history, setHistory] = useState<string[]>([]);
  const [engineOk, setEngineOk] = useState<boolean | null>(null);
  const [engineKind, setEngineKind] = useState<EngineKind | null>(null);
  const [autoAnalyse, setAutoAnalyse] = useState(false);
  const [settings, setSettings] = useState(getSettings());
  const [showSettings, setShowSettings] = useState(false);
  const [mode, setModeState] = useState<CoachMode>(() => getMode(lsStore));
  const [previewFen, setPreviewFen] = useState<string | null>(null);
  const [retry, setRetry] = useState<RetryState | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [theme, setTheme] = useState<string>(() =>
    typeof document !== 'undefined' ? document.documentElement.dataset.theme ?? 'dark' : 'dark');

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, []);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('cg-theme', next);
      const host = location.hostname;
      const domain = host === 'creativegrace.tech' || host.endsWith('.creativegrace.tech')
        ? '; Domain=.creativegrace.tech; Secure' : '';
      document.cookie = `cg-theme=${next}; Path=/; Max-Age=31536000; SameSite=Lax${domain}`;
    } catch { /* private mode */ }
  };

  const chess = chessRef.current;
  const displayFen = previewFen ?? fen;

  const displayPieces = useMemo(() => {
    try { return new Chess(displayFen).board(); } catch { return chess.board(); }
  }, [displayFen]); // eslint-disable-line react-hooks/exhaustive-deps

  const turn = chess.turn();
  const inCheck = chess.inCheck();
  const isGameOver = chess.isGameOver();

  const legalTargets: string[] = useMemo(() => {
    if (!selected || previewFen) return [];
    try {
      return chess.moves({ square: selected as Square, verbose: true }).map((m) => m.to);
    } catch {
      return [];
    }
  }, [selected, fen, previewFen]); // eslint-disable-line react-hooks/exhaustive-deps

  function refresh() {
    setFen(chess.fen());
    setHistory(chess.history());
    if (chess.isCheckmate()) {
      setStatus(`Checkmate — ${chess.turn() === 'w' ? 'Black' : 'White'} wins. Game saved locally.`);
      setStatusKind('good');
      persistFinishedGame();
    } else if (chess.isStalemate()) {
      setStatus('Stalemate — drawn. Game saved locally.');
      setStatusKind('info');
      persistFinishedGame();
    } else if (chess.isDraw()) {
      setStatus('Drawn position. Game saved locally.');
      setStatusKind('info');
      persistFinishedGame();
    } else if (chess.inCheck()) {
      setStatus(`Check! ${chess.turn() === 'w' ? 'White' : 'Black'} to move must get out of check.`);
      setStatusKind('bad');
    }
  }

  function persistFinishedGame() {
    try {
      const pgn = chess.pgn();
      if (!pgn || savedPgns.current.has(pgn)) return;
      savedPgns.current.add(pgn);
      saveGame(lsStore, {
        pgn,
        result: chess.isCheckmate() ? (chess.turn() === 'w' ? '0-1' : '1-0') : 'draw',
        accuracy: null,
        mistakes: 0
      });
      setRefreshKey((k) => k + 1);
    } catch { /* never break the UI for storage */ }
  }

  function loadPracticeFen(f: string, opts: { showUci?: string | null; retry?: RetryState; note?: string } = {}) {
    try {
      chessRef.current = new Chess(f);
    } catch {
      setStatus('That position could not be loaded.');
      setStatusKind('bad');
      return;
    }
    setTab('practice');
    setSelected(null);
    setResult(null);
    setExplanation(null);
    setReplies([]);
    setThreats([]);
    setPreviewFen(null);
    setRetry(opts.retry ?? null);
    if (opts.showUci) {
      const p = parseUci(opts.showUci);
      if (p && isUciLegal(f, opts.showUci)) {
        setArrows([{ from: p.from, to: p.to, color: '#39c26d', width: 3 }]);
        setHighlights([p.from, p.to]);
      } else {
        setArrows([]);
        setHighlights([]);
      }
    } else {
      setArrows([]);
      setHighlights([]);
    }
    setStatus(opts.note ?? (opts.retry ? `Retry from ${opts.retry.source}: find the best move — the solution is hidden.` : 'Position loaded.'));
    setStatusKind('info');
    refresh();
  }

  function onSquareClick(sq: string) {
    if (analyzing || previewFen) return;
    if (selected && legalTargets.includes(sq)) {
      const mover = chess.get(selected as Square);
      const isPromo = mover?.type === 'p' && (sq[1] === '8' || sq[1] === '1');
      try {
        const mv = chess.move({ from: selected, to: sq, promotion: isPromo ? 'q' : undefined });
        const playedUci = mv.from + mv.to + (mv.promotion || '');
        setSelected(null);
        if (retry) {
          judgeRetry(playedUci);
        } else {
          setArrows([]);
          setHighlights([]);
          setResult(null);
          setExplanation(null);
          setReplies([]);
          setThreats([]);
          setStatus(isPromo ? 'Promoted to queen (Phase 1 auto-queen; choice UI comes later).' : '');
          setStatusKind('info');
        }
        refresh();
        if (autoAnalyse && !retry) void runAnalysis();
      } catch {
        setStatus('Illegal move — that square is not legal for the selected piece.');
        setStatusKind('bad');
      }
      return;
    }
    const piece = chess.get(sq as Square);
    if (piece && piece.color === chess.turn()) {
      setSelected(sq);
    } else if (selected) {
      setStatus('Illegal move — the selected piece cannot go there (legal targets are dotted).');
      setStatusKind('bad');
      setSelected(null);
    } else {
      setSelected(null);
    }
  }

  function judgeRetry(playedUci: string) {
    if (!retry) return;
    const norm = (u: string) => u.replace(/q$/, '');
    const ok = norm(playedUci) === norm(retry.bestUci);
    const q = getQueue(lsStore).find((x) => x.fen === chess.fen() || x.bestUci === retry.bestUci);
    if (ok) {
      setStatus(`Correct — ${retry.bestSan} was the move. Solved!`);
      setStatusKind('good');
      if (q) recordAttempt(lsStore, q.id, true);
      else {
        enqueueRetry(lsStore, { fen: chess.fen(), bestUci: retry.bestUci, bestSan: retry.bestSan, source: retry.source, category: 'tactics' });
      }
    } else {
      setStatus(`Not quite — the strongest move was ${retry.bestSan}. The position stays on the board; try to see why.`);
      setStatusKind('bad');
      if (q) recordAttempt(lsStore, q.id, false);
    }
    const p = parseUci(retry.bestUci);
    if (p) {
      setArrows([{ from: p.from, to: p.to, color: '#39c26d', width: 3 }]);
      setHighlights([p.from, p.to]);
    }
    setRetry(null);
    setRefreshKey((k) => k + 1);
  }

  async function runAnalysis() {
    if (retry) return;
    setAnalyzing(true);
    setStatus('Asking Stockfish…');
    setStatusKind('info');
    try {
      const res = await analyzePosition(chess.fen());
      setEngineKind(getLastEngineKind());
      setResult(res);
      const defensive = chess.inCheck();
      const mainColor = defensive ? '#4a90d9' : '#39c26d';
      const next: Arrow[] = [];
      const hl: string[] = [];
      res.lines.slice(0, 3).forEach((ln, i) => {
        const p = parseUci(ln.pv[0]);
        if (!p || !isUciLegal(chess.fen(), ln.pv[0])) return;
        if (i === 0) {
          next.push({ from: p.from, to: p.to, color: mainColor, width: 3 });
          hl.push(p.from, p.to);
        } else {
          next.push({ from: p.from, to: p.to, color: i === 1 ? '#9ccc65' : '#8a8a8a', width: 1.6, dashed: true });
        }
      });
      const scan = scanOpponentCaptures();
      setThreats(scan.descriptions);
      if (scan.arrow) next.push(scan.arrow);
      setArrows(next);
      setHighlights([...new Set(hl)]);
      setExplanation(buildExplanation(chess.fen(), res.lines, res.bestmove, mode));
      setReplies([]);
      setStatus(
        res.lines[0]
          ? `Stockfish (depth ${res.depth}): best ${res.bestmove} (${formatScore(res.lines[0])}). ` +
            (defensive ? 'Shown BLUE — a defensive resource.' : 'Shown GREEN.') +
            ' Fetching the strongest reply…'
          : `Stockfish replied with bestmove ${res.bestmove}.`
      );
      setStatusKind('good');
      await fetchReply(res, 0);
      setStatus('Analysis complete. Replies below are engine-checked at lower depth — still not predictions of a human.');
    } catch (e) {
      setStatus(String((e as Error).message));
      setStatusKind('bad');
    } finally {
      setAnalyzing(false);
    }
  }

  async function fetchReply(res: AnalyzeResult, lineIdx: number) {
    const ln = res.lines[lineIdx];
    if (!ln) return;
    const candidateUci = ln.pv[0];
    const candidateSan = uciToSan(chess.fen(), candidateUci) ?? candidateUci;
    const afterFen = applyUci(chess.fen(), candidateUci);
    if (!afterFen) return;
    const s = getSettings();
    const replyDepth = Math.max(8, s.depth - 6);
    try {
      const rep = await analyzePosition(afterFen, {
        depth: replyDepth, multipv: 3, movetime: 0, threads: s.threads, hash: s.hash
      });
      const rl = rep.lines[0];
      const replyUci = rep.bestmove && rep.bestmove !== '(none)' ? rep.bestmove : (rl?.pv[0] ?? null);
      const replySan = replyUci ? uciToSan(afterFen, replyUci) : null;
      const continuationSans: string[] = [];
      if (rl) {
        let f: string | null = afterFen;
        for (const u of rl.pv.slice(0, 5)) {
          if (!f) break;
          const san = uciToSan(f, u);
          if (!san) break;
          continuationSans.push(san);
          f = applyUci(f, u);
        }
      }
      const whiteCp = rl ? lineToWhiteCp(rl.scoreType, rl.score) : 0;
      const replier = afterFen.split(' ')[1] === 'w' ? 'w' : 'b';
      const oriented = sideCp(whiteCp, replier);
      const achieves = rl
        ? describeContinuation(rl.scoreType, oriented, replyDepth)
        : 'no reply score was returned';
      const entry: Reply = {
        candidateUci, candidateSan,
        replyUci, replySan,
        replyDepth, achieves, continuationSans, engine: true
      };
      setReplies((r) => {
        const others = r.filter((x) => x.candidateUci !== candidateUci);
        return [...others, entry].sort((a, b) => a.candidateUci.localeCompare(b.candidateUci));
      });
    } catch {
      const heuristics = scanOpponentCaptures().descriptions.slice(0, 2).join(' ');
      setReplies((r) => [...r.filter((x) => x.candidateUci !== candidateUci), {
        candidateUci, candidateSan,
        replyUci: null, replySan: null, replyDepth: 0,
        achieves: `Engine reply analysis failed — fall back to the local scan: ${heuristics}`,
        continuationSans: [], engine: false
      }]);
    }
  }

  function scanOpponentCaptures(): { descriptions: string[]; arrow: Arrow | null } {
    const facts = computeFacts(chess);
    const opp = turn === 'w' ? 'Black' : 'White';
    if (facts.oppChecksAgainstMe.length > 0) {
      const c = facts.oppChecksAgainstMe[0];
      return {
        descriptions: [`${opp} has a check available right now: ${c.san}. Checks must be answered — look at escape squares first.`],
        arrow: { from: c.from, to: c.to, color: '#e05252', width: 2.4, dashed: true }
      };
    }
    // Opponent captures in the current position are not directly generatable
    // (move gen is side-to-move only); report what THEY attack via hanging.
    if (facts.myHanging.length > 0) {
      const h = facts.myHanging[0];
      return {
        descriptions: [
          `Your ${h.piece === 'p' ? 'pawn' : h.piece.toUpperCase() + ' piece'} on ${h.square} is ${h.undefended ? 'undefended' : 'under-defended'} — ${opp} attacks it ${h.attackers} time(s).`
        ],
        arrow: null
      };
    }
    return { descriptions: ['No immediate checks or loose pieces found by the local scan.'], arrow: null };
  }

  function playBestMove() {
    if (!result || retry) return;
    const p = parseUci(result.bestmove);
    if (!p) {
      setStatus('Engine returned an unparseable move.');
      setStatusKind('bad');
      return;
    }
    try {
      const mover = chess.get(p.from as Square);
      const isPromo = mover?.type === 'p' && (p.to[1] === '8' || p.to[1] === '1');
      chess.move({ from: p.from, to: p.to, promotion: p.promotion || (isPromo ? 'q' : undefined) });
      setSelected(null);
      setArrows([]);
      setHighlights([]);
      setResult(null);
      setExplanation(null);
      setReplies([]);
      refresh();
    } catch {
      setStatus('Engine move did not apply (position changed?). Re-analyse.');
      setStatusKind('bad');
    }
  }

  function undo() {
    chess.undo();
    setSelected(null);
    setArrows([]);
    setHighlights([]);
    setResult(null);
    setExplanation(null);
    setReplies([]);
    setThreats([]);
    setPreviewFen(null);
    setRetry(null);
    setStatus('Move undone.');
    setStatusKind('info');
    refresh();
  }

  function previewLine(fenBefore: string, ucis: string[]) {
    let f: string | null = fenBefore;
    for (const u of ucis) {
      if (!f) break;
      f = applyUci(f, u);
    }
    if (f) {
      setPreviewFen(f);
      setStatus('Previewing a line — your live game is untouched. Press “Back to live” to return.');
      setStatusKind('info');
    }
  }

  const whiteShare = evalToWhiteShare(result?.lines[0]);
  void PIECE_VALUE;

  return (
    <>
      <header className="cg-topbar">
        <a className="tb-brand" href="../" aria-label="Creative Grace Game Lab">
          <svg viewBox="0 0 64 64" width="28" height="28" role="img" aria-label="Creative Grace">
            <defs>
              <linearGradient id="cg-cobalt-grad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#4168D6" /><stop offset="0.52" stopColor="#3557B7" /><stop offset="1" stopColor="#223B89" />
              </linearGradient>
              <linearGradient id="cg-gold-grad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#FFD466" /><stop offset="1" stopColor="#E59822" />
              </linearGradient>
            </defs>
            <rect x="4" y="4" width="56" height="56" rx="16" fill="url(#cg-cobalt-grad)" />
            <rect x="4.5" y="4.5" width="55" height="55" rx="15.5" fill="none" stroke="#FFFFF5" strokeOpacity="0.24" />
            <path d="M32 13 48.3 22.4v18.9L32 51 15.7 41.3V22.4Z" fill="#FFFFF5" fillOpacity="0.12" />
            <g fill="none" stroke="#F4F1EB" strokeWidth="4" strokeLinecap="round">
              <circle cx="21.5" cy="32" r="9" pathLength="360" strokeDasharray="290 70" transform="rotate(35 21.5 32)" />
              <circle cx="42.5" cy="32" r="9" pathLength="360" strokeDasharray="275 85" transform="rotate(42.5 42.5 32)" />
              <path d="M41 32h9" />
            </g>
            <path d="M44 4.5A10.5 10.5 0 0 1 54.5 15" fill="none" stroke="url(#cg-gold-grad)" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="54.5" cy="15" r="3" fill="url(#cg-gold-grad)" />
          </svg>
          <span className="tb-wordmark"><span className="tb-brand-name">Creative Grace</span> <span className="tb-pill">Chessmaster</span></span>
        </a>
        <div className="tb-right">
          <a className="tb-link" href="../">Game Lab</a>
          <div className="tb-menu" ref={menuRef}>
            <button className="tb-universe-btn" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} aria-haspopup="true">
              Universe ▾
            </button>
            {menuOpen && (
              <div className="tb-menu-pop" role="menu">
                <a href="https://creativegrace.tech"><span>Creative Grace</span><span className="host">creativegrace.tech</span></a>
                <a href="https://aerospace.creativegrace.tech"><span>Aerospace</span><span className="host">aerospace</span></a>
                <a href="https://game.creativegrace.tech"><span>Game Lab</span><span className="host">game</span></a>
                <a href="https://software.creativegrace.tech"><span>Software</span><span className="host">software</span></a>
                <a href="https://promise.creativegrace.tech"><span>Promise Grace</span><span className="host">promise</span></a>
              </div>
            )}
          </div>
          <button className="tb-theme" onClick={toggleTheme} aria-label="Toggle theme">
            {theme === 'dark' ? (
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
            )}
          </button>
        </div>
      </header>
      <div className="cm-root">
      <div className="cm-header">
        <h1>♞ Chessmaster AI 2.0</h1>
        <span className="phase">Phases 1–4 — coach support</span>
        <span className={`phase${engineKind ? ' engine-on' : ''}`}>
          {engineKind === 'turbo'
            ? 'Turbo · Native Stockfish 19'
            : engineKind === 'browser'
              ? 'Browser · Stockfish WASM'
              : 'engine: not checked'}
        </span>
        <span className="phase">{MODE_INFO[mode].title}</span>
      </div>

      <div className="cm-row" role="tablist">
        <button className={tab === 'practice' ? 'primary' : ''} onClick={() => setTab('practice')}>Practice board</button>
        <button className={tab === 'review' ? 'primary' : ''} onClick={() => setTab('review')}>Game review (PGN)</button>
        <button className={tab === 'training' ? 'primary' : ''} onClick={() => { setTab('training'); setRefreshKey((k) => k + 1); }}>Training & dashboard</button>
      </div>

      {tab === 'practice' && (
      <div className="cm-layout">
        <div className="cm-board-card">
          {previewFen && (
            <div className="cm-row">
              <span className="phase">previewing line</span>
              <button onClick={() => { setPreviewFen(null); setStatus('Back at your live position.'); setStatusKind('info'); }}>Back to live</button>
            </div>
          )}
          {retry && (
            <div className="cm-row">
              <span className="phase">retry exercise — solution hidden</span>
              <button onClick={() => { setRetry(null); setStatus('Retry cancelled.'); setStatusKind('info'); }}>Give up (show nothing)</button>
            </div>
          )}
          <div className="cm-board-wrap">
            <div>
              <div className="cm-evalbar" style={{ height: '100%', minHeight: 320 }} title="Evaluation bar (white share)">
                <div className="white" style={{ height: `${Math.round(whiteShare * 100)}%` }} />
                <div className="black" />
              </div>
              <div className="cm-eval-label">{formatScore(result?.lines[0])}</div>
            </div>
            <div className="cm-board">
              <Board
                pieces={displayPieces}
                orientation={orientation}
                selected={selected}
                legalTargets={legalTargets}
                arrows={showArrows ? arrows : []}
                highlights={showArrows ? highlights : []}
                interactive={!previewFen}
                onSquare={onSquareClick}
              />
            </div>
          </div>

          <div className="cm-row">
            <button className="primary" disabled={analyzing || isGameOver || !!retry || !!previewFen} onClick={runAnalysis}>
              {analyzing ? 'Analysing…' : 'Analyse (Stockfish)'}
            </button>
            <button disabled={!result || analyzing || !!retry} onClick={playBestMove}>Play best move</button>
            <button disabled={history.length === 0} onClick={undo}>Undo</button>
            <button onClick={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}>Flip board</button>
            <button
              onClick={() => {
                chessRef.current = new Chess();
                setSelected(null);
                setArrows([]);
                setHighlights([]);
                setResult(null);
                setExplanation(null);
                setReplies([]);
                setThreats([]);
                setPreviewFen(null);
                setRetry(null);
                setStatus('New position.');
                setStatusKind('info');
                refresh();
              }}
            >
              Reset
            </button>
          </div>

          <div className="cm-row">
            <label>
              <input type="checkbox" checked={showArrows} onChange={(e) => setShowArrows(e.target.checked)} />
              Show arrows
            </label>
            <label>
              <input type="checkbox" checked={autoAnalyse} onChange={(e) => setAutoAnalyse(e.target.checked)} />
              Auto-analyse after my moves
            </label>
          </div>

          <div className={`cm-status ${statusKind === 'bad' ? 'bad' : statusKind === 'good' ? 'good' : ''}`}>{status}</div>
          <div className="cm-legend">
            <i style={{ background: '#39c26d' }} /> recommended
            <i style={{ background: '#4a90d9' }} /> defensive (in check)
            <i style={{ background: '#e05252' }} /> opponent check/loose piece (local scan)
            <i style={{ background: '#e6c619' }} /> key squares
          </div>
          <h3>Move history</h3>
          <div className="cm-moves">
            {history.length === 0 ? 'No moves yet.' : history.map((m, i) => (
              <span key={i}>
                {i % 2 === 0 && <b>{i / 2 + 1}. </b>}{m}{' '}
              </span>
            ))}
          </div>
          <div className="cm-fen">FEN: {displayFen}</div>
        </div>

        <div className="cm-panel">
          <h2>Coach explains ({MODE_INFO[mode].title})</h2>
          {!explanation && <div className="cm-status">Press “Analyse”. Every claim below is checked against the legal position — if the idea is unclear, the coach says so.</div>}
          {explanation && (
            <div className="cm-lines">
              <div className="cm-line"><b>{explanation.headline}</b></div>
              {explanation.bullets.map((b, i) => (
                <div className="cm-line" key={i}>{b}</div>
              ))}
            </div>
          )}

          <h2>Opponent responses</h2>
          {!result && <div className="cm-status">Strongest replies appear here after analysis — engine-checked, never guesses about a human.</div>}
          {result && repliesLoading === false && replies.length === 0 && analyzing && (
            <div className="cm-status">Computing strongest reply…</div>
          )}
          <div className="cm-lines">
            {replies.map((r) => (
              <div className="cm-line" key={r.candidateUci}>
                <b>{r.candidateSan}</b>
                {r.replySan ? (
                  <>
                    {' → strongest reply '}
                    <b>{r.replySan}</b>
                    <span className="pv"> (engine, depth {r.replyDepth})</span>
                    <div className="pv">It {r.achieves}.</div>
                    {r.continuationSans.length > 1 && (
                      <div className="pv">Good continuation for you: {r.continuationSans.slice(1).join(' ')}</div>
                    )}
                    <div className="cm-row" style={{ margin: '6px 0 0' }}>
                      <button onClick={() => previewLine(chess.fen(), [r.candidateUci])}>Preview my move</button>
                      <button onClick={() => previewLine(chess.fen(), [r.candidateUci, r.replyUci!])}>Preview reply</button>
                    </div>
                  </>
                ) : (
                  <div className="pv">{r.achieves}</div>
                )}
              </div>
            ))}
          </div>
          {result && result.lines.length > 1 && (
            <div className="cm-row">
              <button
                disabled={analyzing || repliesLoading}
                onClick={async () => {
                  setRepliesLoading(true);
                  for (let i = 1; i < Math.min(3, result.lines.length); i++) {
                    await fetchReply(result, i);
                  }
                  setRepliesLoading(false);
                }}
              >
                {repliesLoading ? 'Checking replies…' : 'Check replies to alternatives too'}
              </button>
            </div>
          )}

          <h2>Engine lines</h2>
          {result ? (
            <div className="cm-lines">
              {result.lines.map((ln) => (
                <div className="cm-line" key={ln.multipv}>
                  <b>#{ln.multipv}</b> <b>{ln.pv[0]}</b> <span>({formatScore(ln)})</span>
                  <div className="pv">{ln.pv.join(' ')}</div>
                </div>
              ))}
              <h3>Threats (grounded local scan)</h3>
              {threats.map((t, i) => (
                <div className="cm-line" key={i}>{t}</div>
              ))}
            </div>
          ) : (
            <div className="cm-status">No lines yet.</div>
          )}

          <h2>Connection</h2>
          <div className="cm-row">
            <button
              onClick={async () => {
                const ok = await checkHealth(settings.base);
                setEngineOk(ok);
                setStatus(ok ? `Engine reachable at ${settings.base}.` : `Engine offline at ${settings.base} — run: npm run engine`);
                setStatusKind(ok ? 'good' : 'bad');
              }}
            >
              Test engine
            </button>
            <button onClick={() => setShowSettings((s) => !s)}>{showSettings ? 'Hide settings' : 'Settings'}</button>
          </div>
          {showSettings && (
            <div className="cm-settings">
              <label className="full">Engine mode
                <select value={settings.engineMode} onChange={(e) => setSettings({ ...settings, engineMode: e.target.value as EngineMode })} style={{ width: '100%' }}>
                  <option value="auto">Auto — Turbo if running, else Browser WASM</option>
                  <option value="browser">Browser WASM — zero install, no setup</option>
                  <option value="turbo">Local Turbo — native Stockfish 19 bridge</option>
                </select>
              </label>
              <label className="full">Engine URL<input value={settings.base} onChange={(e) => setSettings({ ...settings, base: e.target.value })} style={{ width: '100%' }} /></label>
              <label className="full">Token (from `npm run engine` output)<input value={settings.token} onChange={(e) => setSettings({ ...settings, token: e.target.value })} style={{ width: '100%' }} type="password" /></label>
              <label>Depth<input type="number" min={1} max={30} value={settings.depth} onChange={(e) => setSettings({ ...settings, depth: Number(e.target.value) })} /></label>
              <label>Lines (MultiPV)<input type="number" min={1} max={5} value={settings.multipv} onChange={(e) => setSettings({ ...settings, multipv: Number(e.target.value) })} /></label>
              <label>Threads<input type="number" min={1} max={16} value={settings.threads} onChange={(e) => setSettings({ ...settings, threads: Number(e.target.value) })} /></label>
              <label>Hash (MB)<input type="number" min={16} max={4096} step={16} value={settings.hash} onChange={(e) => setSettings({ ...settings, hash: Number(e.target.value) })} /></label>
              <button
                className="primary full"
                onClick={() => {
                  saveSettings(settings);
                  setStatus('Settings saved locally in this browser only.');
                  setStatusKind('good');
                }}
              >
                Save settings
              </button>
            </div>
          )}
          <h3>Privacy</h3>
          <div className="cm-fen">Analysis runs either in your browser (Stockfish WASM — zero install) or on your Mac via the local Turbo bridge (127.0.0.1, token-protected). No games leave your machine. No telemetry.</div>
        </div>
      </div>
      )}

      {tab === 'review' && (
        <div className="cm-panel" style={{ marginTop: 16 }}>
          <ReviewPanel
            store={lsStore}
            onInspect={(f, uci, label) => {
              loadPracticeFen(f, { showUci: uci, note: `${label} — solution shown with a green arrow. Switch to “Retry without solution” from the review to test yourself.` });
              setRefreshKey((k) => k + 1);
            }}
            onRetry={(f, uci, san, source) => {
              loadPracticeFen(f, { retry: { bestUci: uci, bestSan: san, source } });
            }}
          />
        </div>
      )}

      {tab === 'training' && (
        <div className="cm-panel" style={{ marginTop: 16 }}>
          <TrainingPanel
            store={lsStore}
            mode={mode}
            onMode={(m) => { setModeState(m); persistMode(lsStore, m); setRefreshKey((k) => k + 1); }}
            onRetry={(f, uci, san, source) => {
              loadPracticeFen(f, { retry: { bestUci: uci, bestSan: san, source } });
            }}
            refreshKey={refreshKey}
          />
        </div>
      )}
      </div>
    </>
  );
}
