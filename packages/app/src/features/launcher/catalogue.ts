import type { SqlDatabase } from '../../storage/types.js';
import { getTmdbApiKey } from '../../storage/settings.js';
import { cleanVodTitle, tmdbAuth, tmdbFetch } from '../../sync/tmdb.js';
import type { TmdbFetch } from '../../sync/tmdb.js';
import { CONTINUE_CLEAR_KEY, CONTINUE_HIDE_PREFIX, VOD_CONTINUE_CLEAR_KEY } from '../../storage/continueList.js';

// Ukendt klassifikation vises aldrig. Kun bekraeftede TMDB-billeder bruges.
const BLOCKED = /(?:\b(?:xxx|adult|adults|porn|porno|pornografi|pornography|erotic|erotik|erotica|sex|sexy|playboy|hustler|brazzers|onlyfans)\b|18\s*\+)/iu;
export function allowedHomeText(...values: (string | null)[]): boolean {
  return !values.some(value => BLOCKED.test(value ?? ''));
}
export function homeImage(path: unknown, wide = false): string | null {
  return typeof path === 'string' && /^\/[a-zA-Z0-9_-]+\.(jpg|png|webp)$/.test(path)
    ? `https://image.tmdb.org/t/p/${wide ? 'w1280' : 'w342'}${path}` : null;
}
export interface HomeTitle {
  key: string; title: string; kind: 'movie' | 'series'; poster: string;
  backdrop: string | null; description: string; year: number | null;
  uri: string; progress: number; remainingSeconds?: number; added: number; updated: number;
}
interface Candidate {
  key: string; name: string; kind: 'movie' | 'series'; category: string | null;
  tmdb_id: number; added_ms: number | null; episode_key: string | null;
  position_s: number | null; duration_s: number | null; updated_ms: number | null;
}
interface Classification { safe: number; poster: string | null; backdrop: string | null; description: string; checked_ms: number; year: number | null }
export interface HomeSnapshot { version: 1; generatedAt: number; newest: HomeTitle[]; continuing: HomeTitle[] }

export function homeSection(url: string): 'home' | 'movies' | 'series' | 'settings' | 'update' | null {
  const match = /^norstream:\/\/home\/(home|movies|series|settings|update)$/.exec(url);
  return match === null ? null : match[1] as 'home' | 'movies' | 'series' | 'settings' | 'update';
}

export function selectHomeTitles(titles: HomeTitle[], now = Date.now()): HomeSnapshot {
  const unique = [...new Map(titles.map(title => [title.key, title])).values()];
  return { version: 1, generatedAt: now,
    newest: [...unique].sort((a, b) => b.added - a.added).slice(0, 16),
    continuing: unique.filter(title => title.progress > 0 && title.progress < 0.95)
      .sort((a, b) => b.updated - a.updated).slice(0, 12) };
}

/** Laeser kun aktive kilder og fornyer hoejst 24 klassifikationer per tur. Ingen stream-kald. */
export async function buildHomeSnapshot(db: SqlDatabase, fetcher: TmdbFetch = tmdbFetch, now = Date.now(), requestLimit = 24, canContinue: () => boolean = () => true): Promise<HomeSnapshot> {
  await db.execAsync(`CREATE TABLE IF NOT EXISTS home_classifications (
    kind TEXT NOT NULL, tmdb_id INTEGER NOT NULL, safe INTEGER NOT NULL,
    poster TEXT, backdrop TEXT, description TEXT NOT NULL, year INTEGER, checked_ms INTEGER NOT NULL,
    PRIMARY KEY(kind, tmdb_id))`);
  const rows = await db.getAllAsync<Candidate>(`
    WITH progress AS (
      SELECT COALESCE(e.series_key, p.item_key) AS title_key, p.item_key, p.position_s,
        p.duration_s, p.updated_ms, ROW_NUMBER() OVER (
        PARTITION BY COALESCE(e.series_key, p.item_key) ORDER BY p.updated_ms DESC) AS n
      FROM vod_progress p LEFT JOIN episodes e ON e.key = p.item_key
      WHERE NOT EXISTS (SELECT 1 FROM vod_watched w WHERE w.item_key = p.item_key)
    ), candidates AS (
      SELECT i.key, i.name, i.kind, c.name AS category, fp.tmdb_id, i.added_ms,
        CASE WHEN p.item_key != i.key THEN p.item_key END AS episode_key,
        CASE WHEN p.updated_ms > MAX(
          COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = ?), 0),
          COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = ?), 0),
          COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = ? || i.key), 0)
        ) THEN p.position_s END AS position_s, p.duration_s, p.updated_ms
      FROM vod_items i JOIN sources s ON s.id = i.source_id AND s.enabled != 0
      JOIN vod_posters fp ON fp.item_key = i.key AND fp.metadata_version = 1 AND fp.tmdb_id > 0
      LEFT JOIN vod_categories c ON c.id = i.category_id
      LEFT JOIN progress p ON p.title_key = i.key AND p.n = 1
    )
    SELECT * FROM (SELECT * FROM candidates WHERE kind = 'movie' ORDER BY added_ms DESC LIMIT 32)
    UNION SELECT * FROM (SELECT * FROM candidates WHERE kind = 'series' ORDER BY added_ms DESC LIMIT 32)
    UNION SELECT * FROM (SELECT * FROM candidates WHERE position_s >= 60 ORDER BY updated_ms DESC LIMIT 24) ORDER BY updated_ms DESC, added_ms DESC
  `, [CONTINUE_CLEAR_KEY, VOD_CONTINUE_CLEAR_KEY, CONTINUE_HIDE_PREFIX + 'vod:']);
  const apiKey = await getTmdbApiKey(db);
  let requests = 0;
  let networkAvailable = true;
  const titles: HomeTitle[] = [];
  for (const row of rows) {
    if (!allowedHomeText(row.name, row.category) || !Number.isSafeInteger(row.tmdb_id)) continue;
    let meta = await db.getFirstAsync<Classification>(
      'SELECT * FROM home_classifications WHERE kind = ? AND tmdb_id = ?', [row.kind, row.tmdb_id]);
    if (meta === null || now - meta.checked_ms > 7 * 86400_000) {
      if (apiKey === null || !networkAvailable || requests >= requestLimit || !canContinue()) continue;
      requests += 1;
      const auth = tmdbAuth(apiKey);
      try {
        const response = await fetcher(`https://api.themoviedb.org/3/${row.kind === 'movie' ? 'movie' : 'tv'}/${row.tmdb_id}?language=da-DK${auth.query}`, auth.headers);
        if (!response.ok) throw new Error('Metadata utilgaengelige');
        const data = await response.json() as Record<string, unknown>;
        // Eksplicit false kraeves: tomme/fejlformede svar er ikke godkendelse.
        const description = typeof data.overview === 'string' ? data.overview.slice(0, 500) : '';
        const name = typeof data.title === 'string' ? data.title : typeof data.name === 'string' ? data.name : '';
        const safe = data.id === row.tmdb_id && data.adult === false && name.length > 0 && allowedHomeText(name, description);
        const date = row.kind === 'movie' ? data.release_date : data.first_air_date;
        meta = { safe: safe ? 1 : 0, poster: safe ? homeImage(data.poster_path) : null,
          backdrop: safe ? homeImage(data.backdrop_path, true) : null,
          description: safe ? description : '', year: typeof date === 'string' && /^\d{4}-/.test(date) ? Number(date.slice(0, 4)) : null, checked_ms: now };
        await db.runAsync(`INSERT OR REPLACE INTO home_classifications
          (kind, tmdb_id, safe, poster, backdrop, description, year, checked_ms) VALUES (?,?,?,?,?,?,?,?)`,
          [row.kind, row.tmdb_id, meta.safe, meta.poster, meta.backdrop, meta.description, meta.year, now]);
      } catch { networkAvailable = false; continue; }
    }
    if (meta.safe !== 1 || meta.poster === null) continue;
    titles.push({ key: row.key, title: cleanVodTitle(row.name).title, kind: row.kind,
      poster: meta.poster, backdrop: meta.backdrop, description: meta.description, year: meta.year,
      uri: `norstream://vod/${encodeURIComponent(row.key)}${row.episode_key === null ? '' : `?episode=${encodeURIComponent(row.episode_key)}`}`,
      progress: row.position_s !== null && row.duration_s !== null && row.duration_s > 0 ? row.position_s / row.duration_s : 0,
      remainingSeconds: row.position_s !== null && row.duration_s !== null ? Math.max(0, row.duration_s - row.position_s) : 0,
      added: row.added_ms ?? 0, updated: row.updated_ms ?? 0 });
  }
  // Klassifikationer for slettede titler maa ikke vokse for altid.
  await db.runAsync('DELETE FROM home_classifications WHERE checked_ms < ?', [now - 30 * 86400_000]);
  return selectHomeTitles(titles, now);
}
