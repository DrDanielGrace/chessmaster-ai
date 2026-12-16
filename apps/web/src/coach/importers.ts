// 1-click import of COMPLETED archived games from Lichess and Chess.com.
// Public APIs only — zero credentials, zero live/ongoing games.

export interface ImportedGame {
  id: string;
  source: 'lichess' | 'chesscom';
  white: string;
  black: string;
  result: string;
  date: string;
  timeClass: string;
  pgn: string;
  url: string;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function lichessResult(rec: Record<string, unknown>): string {
  const winner = str(rec.winner);
  if (winner === 'white') return '1-0';
  if (winner === 'black') return '0-1';
  return '1/2-1/2';
}

/** Parse an application/x-ndjson body of Lichess game objects. Never throws. */
export function parseLichessNdjson(text: string): ImportedGame[] {
  if (!text || typeof text !== 'string') return [];
  const out: ImportedGame[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line);
    } catch {
      continue; // skip malformed lines, keep the good ones
    }
    if (!rec || typeof rec !== 'object') continue;
    const pgn = str(rec.pgn);
    if (!pgn) continue;
    const players = (rec.players ?? {}) as Record<string, Record<string, unknown>>;
    const whiteUser = (players.white?.user ?? {}) as Record<string, unknown>;
    const blackUser = (players.black?.user ?? {}) as Record<string, unknown>;
    const id = str(rec.id);
    const ts = Number(rec.lastMoveAt ?? rec.createdAt ?? 0);
    out.push({
      id,
      source: 'lichess',
      white: str(whiteUser.name) || 'White',
      black: str(blackUser.name) || 'Black',
      result: lichessResult(rec),
      date: ts ? new Date(ts).toISOString().slice(0, 10) : '',
      timeClass: str(rec.speed) || str(rec.perf) || '',
      pgn,
      url: str(rec.url) || (id ? `https://lichess.org/${id}` : '')
    });
  }
  return out;
}

/** Fetch the latest completed games for a Lichess user (public API). */
export async function fetchLichessGames(username: string, max = 10): Promise<ImportedGame[]> {
  const u = encodeURIComponent(username.trim());
  const r = await fetch(
    `https://lichess.org/api/games/user/${u}?max=${max}&pgnInJson=true&clocks=false&evals=false`,
    { headers: { Accept: 'application/x-ndjson' } }
  );
  if (!r.ok) {
    throw new Error(
      r.status === 404
        ? `Lichess user "${username}" not found.`
        : `Lichess API error (${r.status}).`
    );
  }
  const games = parseLichessNdjson(await r.text());
  return games.slice(0, max);
}

interface ChessComSide {
  username?: string;
  rating?: number;
  result?: string;
}

function chessComResult(white: ChessComSide, black: ChessComSide): string {
  if (white.result === 'win') return '1-0';
  if (black.result === 'win') return '0-1';
  return '1/2-1/2';
}

/**
 * Parse the JSON body of a Chess.com monthly archive endpoint
 * ({ games: [...] }). Never throws; games without a PGN are skipped.
 */
export function parseChessComGames(json: unknown, max?: number): ImportedGame[] {
  const games = Array.isArray((json as { games?: unknown[] })?.games)
    ? ((json as { games: unknown[] }).games as Record<string, unknown>[])
    : [];
  const out: ImportedGame[] = [];
  for (const g of games) {
    if (!g || typeof g !== 'object') continue;
    const pgn = str(g.pgn);
    if (!pgn) continue;
    const white = (g.white ?? {}) as ChessComSide;
    const black = (g.black ?? {}) as ChessComSide;
    const endTime = Number(g.end_time ?? 0);
    const url = str(g.url);
    out.push({
      id: url || String(g.uuid ?? ''),
      source: 'chesscom',
      white: str(white.username) || 'White',
      black: str(black.username) || 'Black',
      result: chessComResult(white, black),
      date: endTime ? new Date(endTime * 1000).toISOString().slice(0, 10) : '',
      timeClass: str(g.time_class) || '',
      pgn,
      url
    });
  }
  return max ? out.slice(-max) : out;
}

/**
 * Fetch the latest monthly archive for a Chess.com user and return its last
 * `max` completed games.
 */
export async function fetchChessComGames(username: string, max = 10): Promise<ImportedGame[]> {
  const u = encodeURIComponent(username.trim().toLowerCase());
  const list = await fetch(`https://api.chess.com/pub/player/${u}/games/archives`);
  if (!list.ok) {
    throw new Error(
      list.status === 404
        ? `Chess.com user "${username}" not found.`
        : `Chess.com API error (${list.status}).`
    );
  }
  const archives = (await list.json()) as { archives?: string[] };
  const urls = Array.isArray(archives.archives) ? archives.archives : [];
  if (!urls.length) return [];
  const latest = await fetch(urls[urls.length - 1]);
  if (!latest.ok) throw new Error(`Chess.com archive fetch failed (${latest.status}).`);
  return parseChessComGames(await latest.json(), max);
}
