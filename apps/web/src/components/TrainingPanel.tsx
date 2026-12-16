// Phase 4 — coaching modes, learning dashboard, weakness-driven practice queue.
// All data lives in the browser's local storage. Nothing is uploaded anywhere.
import { useState } from 'react';
import { MODE_INFO, type CoachMode } from '../coach/explain';
import {
  getDueQueue,
  getGames,
  getMode,
  getProfile,
  getQueue,
  loadStarterDrills,
  removeQueueItem,
  setMode,
  weaknessRanking,
  type JsonStore,
  type RetryItem
} from '../coach/storage';

const TRAINING_BLURB: Record<string, string> = {
  tactics: 'Tactical puzzles: positions from your games where material was lost.',
  accuracy: 'Accuracy training: quiet positions where small errors added up.',
  'king safety': 'King safety training: positions where your king was exposed.',
  defence: 'Defensive practice: getting out of check and holding together.',
  attack: 'Attacking practice: finding checks, captures and mating ideas.',
  endgame: 'Endgame training: converting advantages with few pieces left.',
  opening: 'Opening principles: development, centre and king safety early on.'
};

export default function TrainingPanel(props: {
  store: JsonStore;
  mode: CoachMode;
  onMode: (m: CoachMode) => void;
  onRetry: (fen: string, bestUci: string, bestSan: string, source: string) => void;
  refreshKey: number;
}) {
  void props.refreshKey;
  const [mode, setModeLocal] = useState<CoachMode>(() => getMode(props.store));
  const profile = getProfile(props.store);
  const games = getGames(props.store);
  const queue = getQueue(props.store);
  const ranking = weaknessRanking(props.store);

  function pickMode(m: CoachMode) {
    setMode(props.store, m);
    setModeLocal(m);
    props.onMode(m);
  }

  const accuracies = games.filter((g) => g.accuracy !== null).slice(0, 10).reverse();
  const due = getDueQueue(props.store);

  function dueBadge(q: RetryItem): string {
    if (q.nextDue) {
      const ms = Date.parse(q.nextDue) - Date.now();
      if (ms <= 0) return 'due now';
      const d = Math.ceil(ms / 86400000);
      return `due in ${d}d`;
    }
    return 'due now';
  }

  return (
    <div>
      <h2>Coaching mode</h2>
      <div className="cm-fen">Modes change how ideas are explained — never which move is recommended. The engine's best move is always the same.</div>
      <div className="cm-row">
        {(Object.keys(MODE_INFO) as CoachMode[]).map((m) => (
          <button key={m} className={mode === m ? 'primary' : ''} onClick={() => pickMode(m)} title={MODE_INFO[m].blurb}>
            {MODE_INFO[m].title}
          </button>
        ))}
      </div>

      <h2>Learning dashboard</h2>
      <div className="cm-lines">
        <div className="cm-line">
          <b>{profile.gamesPlayed}</b> practice games · <b>{profile.gamesReviewed}</b> reviewed ·{' '}
          <b>{Object.values(profile.mistakesByCategory).reduce((a, b) => a + b, 0)}</b> mistakes logged ·{' '}
          <b>{Object.values(profile.solvedByCategory).reduce((a, b) => a + b, 0)}</b> exercises solved
        </div>
        {accuracies.length > 0 && (
          <div className="cm-line">
            <b>Review accuracy (recent): </b>
            <span className="pv">{accuracies.map((g) => `${g.accuracy}%`).join(' → ')}</span>
          </div>
        )}
        {ranking.length > 0 ? (
          <div className="cm-line">
            <b>Weakest areas:</b>
            {ranking.map((r) => (
              <div key={r.category} className="pv">
                {r.category}: {r.mistakes} mistake(s), {r.solved} solved. {TRAINING_BLURB[r.category] || 'Targeted practice below.'}
              </div>
            ))}
          </div>
        ) : (
          <div className="cm-line">No weaknesses recorded yet — review a game or finish a practice game to start building your profile.</div>
        )}
      </div>

      <h2>Practice queue ({queue.length}) — {due.length} due now</h2>
      <div className="cm-fen">Difficult positions from your own games and retries — resurfaced by spaced repetition until they stick.</div>
      <div className="cm-row">
        {due.length > 0 && (
          <button className="primary" onClick={() => {
            const q = due[0];
            props.onRetry(q.fen, q.bestUci, q.bestSan, q.source);
          }}>
            Start next due drill ({due[0].bestSan})
          </button>
        )}
        {queue.length === 0 && (
          <button className="primary" onClick={() => { loadStarterDrills(props.store); props.onMode(mode); }}>
            Load starter drills
          </button>
        )}
      </div>
      {queue.length === 0 && <div className="cm-line">Queue empty. Blunders and missed wins from game reviews land here automatically — or load the starter drills above.</div>}
      <div className="cm-lines">
        {queue.map((q) => (
          <div className="cm-line" key={q.id}>
            <b>{q.bestSan}</b>{' '}
            <span className="pv">
              ({q.category} · from {q.source} · {q.solved}/{q.attempts} solved
              {(q.streak ?? 0) > 0 ? ` · streak ${q.streak}` : ''} · {dueBadge(q)})
            </span>
            <div className="cm-row" style={{ margin: '6px 0 0' }}>
              <button onClick={() => props.onRetry(q.fen, q.bestUci, q.bestSan, q.source)}>Practise</button>
              <button onClick={() => { removeQueueItem(props.store, q.id); props.onMode(mode); }}>Remove</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
