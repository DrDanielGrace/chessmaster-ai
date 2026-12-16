// Phase 4 — local-first memory. A JsonStore keeps this testable in Node;
// the app passes a localStorage-backed store. No network, no telemetry.
import type { CoachMode } from './explain';

export interface JsonStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const memoryStore = (): JsonStore => {
  const m = new Map<string, string>();
  return {
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    setItem: (k, v) => { m.set(k, v); }
  };
};

export interface SavedGame {
  id: string;
  date: string;
  pgn: string;
  result: string;
  accuracy: number | null; // % of reviewed moves without material error
  mistakes: number;
}

export interface RetryItem {
  id: string;
  fen: string;
  bestUci: string;
  bestSan: string;
  source: string;
  category: string;
  added: string;
  attempts: number;
  solved: number;
  // Spaced-repetition fields (optional — older items have none and are
  // treated as immediately due).
  streak?: number;
  intervalDays?: number;
  nextDue?: string; // ISO timestamp
  lastReviewed?: string; // ISO timestamp
}

export interface Profile {
  mistakesByCategory: Record<string, number>;
  solvedByCategory: Record<string, number>;
  gamesPlayed: number;
  gamesReviewed: number;
}

const K = {
  games: 'cm.games',
  queue: 'cm.queue',
  profile: 'cm.profile',
  mode: 'cm.mode'
};

function read<T>(store: JsonStore, key: string, fallback: T): T {
  try {
    const raw = store.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
}

function write(store: JsonStore, key: string, value: unknown) {
  store.setItem(key, JSON.stringify(value));
}

export function getGames(store: JsonStore): SavedGame[] {
  return read<SavedGame[]>(store, K.games, []);
}

export function saveGame(store: JsonStore, game: Omit<SavedGame, 'id' | 'date'>): SavedGame {
  const games = getGames(store);
  const full: SavedGame = {
    ...game,
    id: `g${Date.now()}${Math.floor(Math.random() * 1000)}`,
    date: new Date().toISOString()
  };
  games.unshift(full);
  write(store, K.games, games.slice(0, 200));
  const p = getProfile(store);
  p.gamesPlayed += 1;
  write(store, K.profile, p);
  return full;
}

export function getProfile(store: JsonStore): Profile {
  return read<Profile>(store, K.profile, {
    mistakesByCategory: {},
    solvedByCategory: {},
    gamesPlayed: 0,
    gamesReviewed: 0
  });
}

export function recordMistake(store: JsonStore, category: string) {
  const p = getProfile(store);
  p.mistakesByCategory[category] = (p.mistakesByCategory[category] || 0) + 1;
  write(store, K.profile, p);
}

export function recordSolved(store: JsonStore, category: string) {
  const p = getProfile(store);
  p.solvedByCategory[category] = (p.solvedByCategory[category] || 0) + 1;
  write(store, K.profile, p);
}

export function markReviewed(store: JsonStore) {
  const p = getProfile(store);
  p.gamesReviewed += 1;
  write(store, K.profile, p);
}

export function getQueue(store: JsonStore): RetryItem[] {
  return read<RetryItem[]>(store, K.queue, []);
}

export function enqueueRetry(store: JsonStore, item: Omit<RetryItem, 'id' | 'added' | 'attempts' | 'solved'>): RetryItem {
  const q = getQueue(store);
  if (q.some((x) => x.fen === item.fen && x.bestUci === item.bestUci)) {
    return q.find((x) => x.fen === item.fen && x.bestUci === item.bestUci)!;
  }
  const full: RetryItem = {
    ...item,
    id: `q${Date.now()}${Math.floor(Math.random() * 1000)}`,
    added: new Date().toISOString(),
    attempts: 0,
    solved: 0
  };
  q.unshift(full);
  write(store, K.queue, q.slice(0, 200));
  return full;
}

/** Leitner-style interval ladder (days). */
export const SRS_INTERVALS = [1, 3, 7, 14, 30] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export function recordAttempt(store: JsonStore, id: string, solved: boolean, now: Date = new Date()) {
  const nowIso = now.toISOString();
  const q = getQueue(store).map((x) => {
    if (x.id !== id) return x;
    const next = { ...x, attempts: x.attempts + 1, solved: x.solved + (solved ? 1 : 0) };
    if (solved) {
      next.streak = (x.streak || 0) + 1;
      next.intervalDays = SRS_INTERVALS[Math.min(next.streak - 1, SRS_INTERVALS.length - 1)];
      next.nextDue = new Date(now.getTime() + next.intervalDays * DAY_MS).toISOString();
    } else {
      next.streak = 0;
      next.intervalDays = 0;
      next.nextDue = nowIso; // misses are due again immediately
    }
    next.lastReviewed = nowIso;
    return next;
  });
  write(store, K.queue, q);
  if (solved) {
    const item = q.find((x) => x.id === id);
    if (item) recordSolved(store, item.category);
  }
}

/**
 * Queue items whose review is due — items without a nextDue (never
 * attempted or pre-SRS) count as due. Sorted soonest-due first.
 */
export function getDueQueue(store: JsonStore, now: Date = new Date()): RetryItem[] {
  const nowMs = now.getTime();
  return getQueue(store)
    .filter((x) => !x.nextDue || Date.parse(x.nextDue) <= nowMs)
    .sort((a, b) => {
      const da = a.nextDue ? Date.parse(a.nextDue) : 0;
      const db = b.nextDue ? Date.parse(b.nextDue) : 0;
      return da - db;
    });
}

export function removeQueueItem(store: JsonStore, id: string) {
  write(store, K.queue, getQueue(store).filter((x) => x.id !== id));
}

/**
 * Three verified tactical drills for a brand-new queue — each bestUci is
 * a legal move in its FEN (enforced by tests in scripts/test-v2.ts).
 */
export const STARTER_DRILLS: Omit<RetryItem, 'id' | 'added' | 'attempts' | 'solved'>[] = [
  {
    fen: '7k/5Q2/6K1/8/8/8/8/8 w - - 0 1',
    bestUci: 'f7g7',
    bestSan: 'Qg7#',
    source: 'starter drills',
    category: 'tactics'
  },
  {
    fen: '4k3/8/8/3q4/2B5/8/8/4K3 w - - 0 1',
    bestUci: 'c4d5',
    bestSan: 'Bxd5',
    source: 'starter drills',
    category: 'tactics'
  },
  {
    fen: '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1',
    bestUci: 'a1a8',
    bestSan: 'Ra8#',
    source: 'starter drills',
    category: 'tactics'
  }
];

/** Add all starter drills (deduped by fen+bestUci) — returns the queue. */
export function loadStarterDrills(store: JsonStore): RetryItem[] {
  for (const d of STARTER_DRILLS) enqueueRetry(store, d);
  return getQueue(store);
}

export function getMode(store: JsonStore): CoachMode {
  const m = read<string>(store, K.mode, 'beginner');
  return m === 'attack' || m === 'defence' || m === 'advanced' ? m : 'beginner';
}

export function setMode(store: JsonStore, mode: CoachMode) {
  write(store, K.mode, mode);
}

/** Weakest categories first (mistakes minus solved), for the dashboard. */
export function weaknessRanking(store: JsonStore): { category: string; mistakes: number; solved: number }[] {
  const p = getProfile(store);
  const cats = new Set([...Object.keys(p.mistakesByCategory), ...Object.keys(p.solvedByCategory)]);
  return [...cats]
    .map((c) => ({
      category: c,
      mistakes: p.mistakesByCategory[c] || 0,
      solved: p.solvedByCategory[c] || 0
    }))
    .sort((a, b) => (b.mistakes - b.solved) - (a.mistakes - a.solved));
}
