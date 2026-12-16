// Phase 3 — PGN game review. Paste a COMPLETED game (e.g. from your
// Chess.com archive). Nothing here touches live games.
import { useState } from 'react';
import { Chess } from 'chess.js';
import { analyzePosition, getSettings } from '../engine-client';
import { fetchChessComGames, fetchLichessGames, type ImportedGame } from '../coach/importers';
import { SAMPLE_GAMES } from '../coach/samples';
import { uciToSan } from '../coach/tactics';
import {
  MISTAKE_CATEGORY,
  classifyLoss,
  fenAfterPlies,
  lineToWhiteCp,
  parsePgn,
  sideCp,
  type ClassifiedMove
} from '../coach/review';
import {
  enqueueRetry,
  markReviewed,
  recordMistake,
  saveGame,
  type JsonStore
} from '../coach/storage';

const SAMPLE_PGN = `[White "You"]
[Black "Opponent"]
[Result "1-0"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0`;

interface TimelinePoint {
  ply: number;
  whiteCp: number;
  label: string;
}

export default function ReviewPanel(props: {
  store: JsonStore;
  onInspect: (fen: string, bestUci: string | null, label: string) => void;
  onRetry: (fen: string, bestUci: string, bestSan: string, source: string) => void;
}) {
  const [pgn, setPgn] = useState(SAMPLE_PGN);
  const [depth, setDepth] = useState(10);
  const [movetime, setMovetime] = useState(400);
  const [maxPlies, setMaxPlies] = useState(80);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [rows, setRows] = useState<ClassifiedMove[]>([]);
  const [sans, setSans] = useState<string[]>([]);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [timeline, setTimeline] = useState<TimelinePoint[]>([]);
  const [importSource, setImportSource] = useState<'lichess' | 'chesscom'>('lichess');
  const [importUser, setImportUser] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [importedGames, setImportedGames] = useState<ImportedGame[]>([]);
  const cancelRef = { current: false };

  async function runImport() {
    const u = importUser.trim();
    if (!u || importBusy) return;
    setImportBusy(true);
    setImportError('');
    setImportedGames([]);
    try {
      const games =
        importSource === 'lichess'
          ? await fetchLichessGames(u, 10)
          : await fetchChessComGames(u, 10);
      setImportedGames(games);
      if (!games.length) setImportError('No completed games with PGN found in the latest archive.');
    } catch (e) {
      setImportError(String((e as Error).message || e));
    } finally {
      setImportBusy(false);
    }
  }

  function loadGame(g: ImportedGame) {
    setPgn(g.pgn);
    setError('');
    setRows([]);
    setTimeline([]);
    setAccuracy(null);
  }

  async function runReview() {
    setError('');
    setRows([]);
    setAccuracy(null);
    const parsed = parsePgn(pgn);
    if (parsed.error) {
      setError(parsed.error);
      return;
    }
    const allSans = parsed.sans;
    if (allSans.length === 0) {
      setError('No moves found in that PGN.');
      return;
    }
    const total = Math.min(allSans.length, maxPlies);
    setRunning(true);
    setCancelled(false);
    cancelRef.current = false;
    const s = getSettings();
    const out: ClassifiedMove[] = [];
    const points: TimelinePoint[] = [];
    try {
      const pos = new Chess();
      for (let i = 0; i < total; i++) {
        if (cancelRef.current) {
          setCancelled(true);
          break;
        }
        setProgress(`Analysing move ${i + 1} of ${total}…`);
        const fenBefore = pos.fen();
        const mover = pos.turn();
        const played = pos.move(allSans[i]);
        if (!played) throw new Error(`Illegal move in PGN at move ${i + 1}: ${allSans[i]}`);
        const playedUci = played.from + played.to + (played.promotion || '');

        const before = await analyzePosition(fenBefore, {
          depth, multipv: 1, movetime, threads: s.threads, hash: s.hash
        });
        const l1 = before.lines[0];
        const bestUci = before.bestmove && before.bestmove !== '(none)' ? before.bestmove : (l1?.pv[0] ?? null);
        const bestSan = bestUci ? uciToSan(fenBefore, bestUci) : null;
        const cpBefore = l1 ? sideCp(lineToWhiteCp(l1.scoreType, l1.score), mover) : 0;
        const hadMate = !!l1 && l1.scoreType === 'mate' && ((mover === 'w' && l1.score > 0) || (mover === 'b' && l1.score < 0));
        const hadMateIn = hadMate && l1 ? Math.abs(l1.score) : null;

        let lossCp = 0;
        let playedMate = false;
        if (bestUci && playedUci === bestUci) {
          lossCp = 0;
          playedMate = hadMate;
        } else {
          const after = await analyzePosition(pos.fen(), {
            depth, multipv: 1, movetime, threads: s.threads, hash: s.hash
          });
          const la = after.lines[0];
          if (la) {
            const cpAfter = sideCp(lineToWhiteCp(la.scoreType, la.score), mover);
            lossCp = Math.max(0, Math.min(100000, cpBefore - cpAfter));
            playedMate = la.scoreType === 'mate' && ((mover === 'w' && la.score > 0) || (mover === 'b' && la.score < 0));
          } else {
            lossCp = 0;
          }
        }
        const label = classifyLoss(lossCp, hadMate, playedMate || playedUci === bestUci);
        out.push({ ply: i + 1, playedSan: played.san, bestSan, lossCp, label, hadMateIn });
        // Timeline uses true white-relative cp: UCI scores are side-to-move.
        const whiteCp = l1 ? (mover === 'w' ? lineToWhiteCp(l1.scoreType, l1.score) : -lineToWhiteCp(l1.scoreType, l1.score)) : 0;
        points.push({ ply: i + 1, whiteCp, label });
        setRows([...out]);
        setTimeline([...points]);
      }
    } catch (e) {
      setError(String((e as Error).message));
      setRunning(false);
      return;
    }
    setRunning(false);
    setProgress('');
    const done = out.filter((r) => r.label === 'best' || r.label === 'good').length;
    const acc = out.length ? Math.round((100 * done) / out.length) : null;
    setAccuracy(acc);
    setSans(allSans);
    // Persist locally: game record, mistake counts, retry queue.
    const serious = out.filter((r) => r.label === 'blunder' || r.label === 'mistake' || r.label === 'missed-mate');
    for (const r of serious) {
      recordMistake(props.store, MISTAKE_CATEGORY[r.label as 'blunder' | 'mistake' | 'missed-mate']);
      if (r.bestSan) {
        const fen = fenAfterPlies(allSans, r.ply - 1);
        const pos2 = new Chess(fen);
        const bm = pos2.moves({ verbose: true }).find((m) => m.san === r.bestSan);
        if (bm) {
          enqueueRetry(props.store, {
            fen,
            bestUci: bm.from + bm.to + (bm.promotion || ''),
            bestSan: r.bestSan,
            source: 'game review',
            category: MISTAKE_CATEGORY[r.label as 'blunder' | 'mistake' | 'missed-mate']
          });
        }
      }
    }
    saveGame(props.store, {
      pgn,
      result: allSans.length ? 'reviewed' : 'reviewed',
      accuracy: acc,
      mistakes: serious.length
    });
    markReviewed(props.store);
  }

  const labelColor: Record<string, string> = {
    best: '#9ccc65', good: '#9ccc65', inaccuracy: '#e6c619', mistake: '#ef9c4a', blunder: '#e05252', 'missed-mate': '#e05252'
  };

  return (
    <div>
      <h2>Game review</h2>
      <div className="cm-fen">
        Paste a <b>completed</b> game as PGN — for example, export one from your Chess.com
        archive (Profile → Archive → Share → copy PGN). This coach never connects to live
        games and cannot assist during play.
      </div>

      <h3>Import completed games</h3>
      <div className="cm-row">
        <select value={importSource} onChange={(e) => setImportSource(e.target.value as 'lichess' | 'chesscom')}>
          <option value="lichess">Lichess</option>
          <option value="chesscom">Chess.com</option>
        </select>
        <input
          value={importUser}
          onChange={(e) => setImportUser(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void runImport(); }}
          placeholder="username"
          style={{ flex: 1, minWidth: 120 }}
        />
        <button onClick={runImport} disabled={importBusy || !importUser.trim()}>
          {importBusy ? 'Fetching…' : 'Fetch games'}
        </button>
      </div>
      {importError && <div className="cm-status bad">{importError}</div>}
      {importedGames.length > 0 && (
        <div className="cm-lines">
          {importedGames.map((g) => (
            <div className="cm-line" key={g.id}>
              <button
                onClick={() => loadGame(g)}
                title={g.url}
                style={{ textAlign: 'left', width: '100%' }}
              >
                <b>{g.white}</b> vs <b>{g.black}</b> · {g.result}
                <span className="pv"> {g.timeClass}{g.date ? ` · ${g.date}` : ''} — click to load</span>
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="cm-row" style={{ marginTop: 8 }}>
        {SAMPLE_GAMES.map((g) => (
          <button key={g.id} title={g.note} onClick={() => { setPgn(g.pgn); setError(''); setRows([]); setTimeline([]); setAccuracy(null); }}>
            {g.title}
          </button>
        ))}
      </div>

      <textarea
        value={pgn}
        onChange={(e) => setPgn(e.target.value)}
        rows={7}
        style={{ width: '100%', marginTop: 8, background: '#141210', color: '#e8e3d9', border: '1px solid #4a443c', borderRadius: 8, padding: 8, fontFamily: 'monospace', fontSize: 12 }}
      />
      <div className="cm-row">
        <label>Depth<input type="number" min={6} max={20} value={depth} onChange={(e) => setDepth(Number(e.target.value))} /></label>
        <label>ms/move<input type="number" min={100} max={3000} step={100} value={movetime} onChange={(e) => setMovetime(Number(e.target.value))} /></label>
        <label>Max plies<input type="number" min={4} max={200} value={maxPlies} onChange={(e) => setMaxPlies(Number(e.target.value))} /></label>
        {!running && <button className="primary" onClick={runReview}>Run review</button>}
        {running && <button onClick={() => { cancelRef.current = true; }}>Stop</button>}
      </div>
      {progress && <div className="cm-status">{progress}</div>}
      {cancelled && <div className="cm-status">Review stopped — partial results below.</div>}
      {error && <div className="cm-status bad">{error}</div>}
      {accuracy !== null && (
        <div className="cm-status good">
          Accuracy {accuracy}% · {rows.filter((r) => r.label === 'blunder' || r.label === 'missed-mate').length} serious errors.
          Serious errors were added to your practice queue in the Training tab.
        </div>
      )}
      {timeline.length > 0 && (
        <EvalTimeline
          points={timeline}
          onJump={(ply) => {
            const fen = fenAfterPlies(sans, ply);
            props.onInspect(fen, null, `Ply ${ply}`);
          }}
        />
      )}
      {rows.length > 0 && (
        <div className="cm-lines">
          {rows.filter((r) => r.label !== 'best' && r.label !== 'good').map((r) => (
            <div className="cm-line" key={r.ply}>
              <b>Move {Math.ceil(r.ply / 2)}{r.ply % 2 === 1 ? '.' : '…'} {r.playedSan}</b>{' '}
              <span style={{ color: labelColor[r.label] }}>{r.label}{r.label === 'missed-mate' && r.hadMateIn ? ` (mate in ${r.hadMateIn} available)` : ''}</span>
              <div className="pv">
                {r.bestSan ? `Better: ${r.bestSan} (cost ≈${(r.lossCp / 100).toFixed(1)} pawns)` : 'No clearly better move found at this depth.'}
              </div>
              <div className="cm-row" style={{ margin: '6px 0 0' }}>
                <button onClick={() => props.onInspect(fenAfterPlies(sans, r.ply - 1), r.bestSan ? bestUciFor(sans, r) : null, `Move ${r.ply}`)}>See solution</button>
                {r.bestSan && (
                  <button onClick={() => {
                    const fen = fenAfterPlies(sans, r.ply - 1);
                    const uci = bestUciFor(sans, r);
                    if (uci) props.onRetry(fen, uci, r.bestSan!, 'game review');
                  }}>Retry without solution</button>
                )}
              </div>
            </div>
          ))}
          {rows.every((r) => r.label === 'best' || r.label === 'good') && (
            <div className="cm-line">No mistakes found at this depth. Well played.</div>
          )}
        </div>
      )}
    </div>
  );
}

const TIMELINE_H = 72;
const TIMELINE_PAD = 8;
const TIMELINE_CAP = 1000; // cp clamp: +-10 pawns

function EvalTimeline(props: { points: TimelinePoint[]; onJump: (ply: number) => void }) {
  const pts = props.points;
  const w = Math.max(pts.length * 10, 60);
  const y = (cp: number) => {
    const v = Math.max(-TIMELINE_CAP, Math.min(TIMELINE_CAP, cp));
    return TIMELINE_PAD + ((TIMELINE_CAP - v) / (2 * TIMELINE_CAP)) * (TIMELINE_H - 2 * TIMELINE_PAD);
  };
  const x = (i: number) =>
    TIMELINE_PAD + (pts.length === 1 ? (w - 2 * TIMELINE_PAD) / 2 : (i * (w - 2 * TIMELINE_PAD)) / (pts.length - 1));
  const mid = y(0);
  const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.whiteCp).toFixed(1)}`).join(' ');
  const dotColor: Record<string, string> = {
    blunder: '#e05252', 'missed-mate': '#e05252', mistake: '#ef9c4a', inaccuracy: '#e6c619'
  };
  return (
    <div className="cm-line" style={{ padding: '6px 4px' }}>
      <div className="pv" style={{ marginBottom: 4 }}>Evaluation timeline (White advantage — click to jump to a ply)</div>
      <svg
        viewBox={`0 0 ${w} ${TIMELINE_H}`}
        width="100%"
        height={TIMELINE_H}
        preserveAspectRatio="none"
        style={{ display: 'block', background: '#141210', borderRadius: 6, border: '1px solid #4a443c' }}
      >
        <line x1={0} y1={mid} x2={w} y2={mid} stroke="#4a443c" strokeDasharray="3 3" />
        <path d={path} fill="none" stroke="#9ccc65" strokeWidth={1.6} />
        {pts.map((p, i) => {
          const c = dotColor[p.label];
          return (
            <circle
              key={p.ply}
              cx={x(i)}
              cy={y(p.whiteCp)}
              r={c ? 3.4 : 1.8}
              fill={c || '#7d766c'}
              style={{ cursor: 'pointer' }}
              onClick={() => props.onJump(p.ply)}
            >
              <title>{`Ply ${p.ply} — ${(p.whiteCp / 100).toFixed(2)} pawns for White${c ? ` (${p.label})` : ''}`}</title>
            </circle>
          );
        })}
      </svg>
    </div>
  );
}

function bestUciFor(sans: string[], r: ClassifiedMove): string | null {
  if (!r.bestSan) return null;
  try {
    const pos = new Chess(fenAfterPlies(sans, r.ply - 1));
    const m = pos.moves({ verbose: true }).find((x) => x.san === r.bestSan);
    return m ? m.from + m.to + (m.promotion || '') : null;
  } catch { return null; }
}
