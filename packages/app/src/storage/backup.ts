import { deriveCountryLoose, normaliseChannelName } from '@norstream/core';
import type { SqlDatabase } from './types.js';
import { withTransaction } from './transaction.js';
import { invalidateEpgTiming } from './epgTiming.js';

/**
 * Sikkerhedskopi af det brugeren selv har lavet: favoritter i deres
 * raekkefoelge, fravalg, egne logoer, skjulte lande, indstillinger, "min
 * liste" og hvor langt film og afsnit er set.
 *
 * Ikke med: adgangskoder (de ligger i Keychain og skal tastes igen),
 * kanaler og programdata (de hentes igen), optagelser (filerne ligger paa
 * telefonen), og de hentede logo-filer (de hentes igen, én gang).
 *
 * **Kildens id er problemet.** Alt brugerens er noeglet paa kanalen, og
 * kanalens noegle begynder med kildens id — et id appen selv finder paa
 * naar man logger ind. Logger man ind paa ny, faar det samme panel et nyt
 * id, og en favorit fra den gamle installation peger paa ingenting. Derfor
 * gemmes kilderne med adresse og brugernavn, og ved gendannelse oversaettes
 * det gamle id til det nye for den kilde der har samme adresse og
 * brugernavn. Findes kilden ikke (endnu), springes dens ting over og
 * taelles.
 */
// Version 2 tilfoejede `password` paa kilderne, saa en ny boks kan logge paa
// panelet af sig selv ud fra en sky-kopi. Kodeordet kommer kun med naar
// kopien lgges KRYPTERET i skyen (loadCreds gives med) — aldrig i en kopi
// der kan ende i klartekst.
//
// Version 3 tilfoejede `channelNames`: navnet paa hver kanal favoritter,
// grupper og egne logoer peger paa. Saa kan en gendannelse paa et ANDET
// panel finde de samme kanaler igen paa navn (normaliseChannelName), naar
// id'erne ikke passer — en 1:1 kopi ogsaa til en anden fil.
export const BACKUP_VERSION = 3;

export interface BackupFollowedSeries {
  seriesKey: string;
  followedMs: number;
  seenEpisodes: number;
  initializedMs: number | null;
  episodes: Array<{ season: number; episode: number; firstSeenMs: number; acknowledgedMs: number | null }>;
}

export interface Backup {
  app: 'norstream';
  version: number;
  exportedMs: number;
  sources: Array<{
    id: string;
    kind: string;
    name: string;
    url: string;
    username: string | null;
    xmltvUrl: string | null;
    /** Panel-kodeordet, kun med i en krypteret sky-kopi. */
    password?: string;
  }>;
  favorites: Array<{ channelId: string; sourceCategoryId: string | null; position: number | null }>;
  /** Grupperne oven paa favoritterne, med deres kanaler. Mangler i aeldre kopier. */
  favoriteGroups?: Array<{ id: string; name: string; position: number; channelIds: string[] }>;
  favoriteExclusions: Array<{ channelId: string; categoryId: string }>;
  logoOverrides: Array<{ channelKey: string; url: string }>;
  hiddenCountries: string[];
  settings: Record<string, string>;
  watchlist: Array<{ itemKey: string; addedMs: number }>;
  progress: Array<{ itemKey: string; positionS: number; durationS: number | null; updatedMs: number }>;
  /** Valgfrit i v3: foelg og nye afsnit, adskilt fra afspilningshistorikken. */
  followedSeries?: BackupFollowedSeries[];
  /**
   * Navnet paa hver kanal favoritter, grupper og egne logoer peger paa
   * (noegle = kanalens sammensatte id). Bruges til at finde de samme kanaler
   * igen paa et andet panel, hvor id'erne er nogle andre.
   */
  channelNames?: Record<string, string>;
  /**
   * Lagt op af den loebende synkronisering (v340), ikke af den ugentlige
   * kopi eller "Gem nu". En boks der slaar synkronisering til, retter sig
   * efter en saadan kopi; en almindelig kopi overskriver den bare.
   */
  synced?: boolean;
}

/** Indstillinger der er brugerens valg, ikke appens bogholderi om hentetider. */
const SETTING_KEYS = [
  'subtitle_language',
  'stream_format',
  'mini_preview_enabled',
  'home_enabled',
  'uniform_audio',
  'youtube_api_key',
  'tmdb_api_key',
  'opensubtitles_api_key',
  'opensubtitles_username',
  'google_search_key',
  'google_search_cx',
  'home_providers',
  'logo_registry_enabled',
  'favorite_group',
  'theme_mode',
  'theme_place',
  'theme_palette',
  'sport_teams',
  'sport_auto_remind',
];
/** Indstillinger per kilde: noeglen ender paa kildens id. */
// Arkivets timekorrektion (archive_shift_minutes:) er fjernet i v423 og
// hverken gemmes eller gendannes; en gammel kopi kan ikke bringe den tilbage.
const SCOPED_SETTING_PREFIXES = [
  'timeshift_dialect:', 'panel_offset_minutes:',
];

/**
 * Henter panel-kodeordet for en kilde, saa en krypteret sky-kopi kan tage det
 * med. Gives kun med af sky-vejen; de rene tests kalder uden, saa
 * `storage/backup.ts` ikke traekker Keychain (react-native) med sig.
 */
export type CredentialLoader = (sourceId: string) => Promise<{ password: string } | null>;

export async function createBackup(
  db: SqlDatabase,
  now = Date.now(),
  loadCreds?: CredentialLoader,
): Promise<Backup> {
  const sources = await db.getAllAsync<{
    id: string;
    kind: string;
    name: string;
    url: string;
    username: string | null;
    xmltv_url: string | null;
  }>('SELECT id, kind, name, url, username, xmltv_url FROM sources ORDER BY sort_order, created_at');
  const favorites = await db.getAllAsync<{
    channel_id: string;
    source_category_id: string | null;
    position: number | null;
  }>('SELECT channel_id, source_category_id, position FROM favorites ORDER BY position IS NULL, position');
  const exclusions = await db.getAllAsync<{ channel_id: string; category_id: string }>(
    'SELECT channel_id, category_id FROM favorite_exclusions',
  );
  const overrides = await db.getAllAsync<{ channel_key: string; url: string }>(
    'SELECT channel_key, url FROM logo_overrides',
  );
  const hidden = await db.getAllAsync<{ name: string }>('SELECT name FROM hidden_countries');
  const settingRows = await db.getAllAsync<{ key: string; value: string }>(
    'SELECT key, value FROM settings',
  );
  const watchlist = await db.getAllAsync<{ item_key: string; added_ms: number }>(
    'SELECT item_key, added_ms FROM vod_watchlist',
  );
  const progress = await db.getAllAsync<{
    item_key: string;
    position_s: number;
    duration_s: number | null;
    updated_ms: number;
  }>('SELECT item_key, position_s, duration_s, updated_ms FROM vod_progress');
  const followed = await db.getAllAsync<{
    series_key: string; followed_ms: number; seen_episodes: number; initialized_ms: number | null;
  }>(`SELECT f.series_key,f.followed_ms,f.seen_episodes,s.initialized_ms
      FROM followed_series f LEFT JOIN followed_series_state s ON s.series_key=f.series_key
      ORDER BY f.followed_ms DESC,f.series_key`);
  const followedEpisodes = await db.getAllAsync<{
    series_key: string; season: number; episode: number; first_seen_ms: number; acknowledged_ms: number | null;
  }>(`SELECT e.series_key,e.season,e.episode,e.first_seen_ms,e.acknowledged_ms
      FROM followed_episode_state e JOIN followed_series f ON f.series_key=e.series_key
      ORDER BY e.series_key,e.season,e.episode`);
  const episodesBySeries = new Map<string, BackupFollowedSeries['episodes']>();
  for (const row of followedEpisodes) {
    const entries = episodesBySeries.get(row.series_key) ?? [];
    entries.push({ season: row.season, episode: row.episode, firstSeenMs: row.first_seen_ms, acknowledgedMs: row.acknowledged_ms });
    episodesBySeries.set(row.series_key, entries);
  }

  const settings: Record<string, string> = {};
  for (const row of settingRows) {
    if (SETTING_KEYS.includes(row.key) || SCOPED_SETTING_PREFIXES.some((p) => row.key.startsWith(p))) {
      settings[row.key] = row.value;
    }
  }

  const groups = await db.getAllAsync<{ id: string; name: string; position: number }>(
    'SELECT id, name, position FROM favorite_groups ORDER BY position',
  );
  const members = await db.getAllAsync<{ group_id: string; channel_id: string }>(
    'SELECT group_id, channel_id FROM favorite_group_members',
  );
  // Navnet paa hver kanal favoritter, grupper og logoer peger paa, saa en
  // gendannelse paa et andet panel kan finde dem igen paa navn.
  const referencedKeys = new Set<string>();
  for (const row of favorites) referencedKeys.add(row.channel_id);
  for (const row of members) referencedKeys.add(row.channel_id);
  for (const row of overrides) referencedKeys.add(row.channel_key);
  const channelNames: Record<string, string> = {};
  if (referencedKeys.size > 0) {
    const keys = Array.from(referencedKeys);
    const placeholders = keys.map(() => '?').join(',');
    const nameRows = await db.getAllAsync<{ id: string; name: string }>(
      `SELECT id, name FROM channels WHERE id IN (${placeholders})`,
      keys,
    );
    for (const nameRow of nameRows) channelNames[nameRow.id] = nameRow.name;
  }

  const backupSources = await Promise.all(
    sources.map(async (row) => {
      const base = {
        id: row.id,
        kind: row.kind,
        name: row.name,
        url: row.url,
        username: row.username,
        xmltvUrl: row.xmltv_url,
      };
      if (loadCreds === undefined) return base;
      const creds = await loadCreds(row.id);
      return creds !== null && creds.password.length > 0 ? { ...base, password: creds.password } : base;
    }),
  );
  return {
    app: 'norstream',
    version: BACKUP_VERSION,
    exportedMs: now,
    sources: backupSources,
    favorites: favorites.map((row) => ({
      channelId: row.channel_id,
      sourceCategoryId: row.source_category_id,
      position: row.position,
    })),
    favoriteGroups: groups.map((group) => ({
      id: group.id,
      name: group.name,
      position: group.position,
      channelIds: members.filter((row) => row.group_id === group.id).map((row) => row.channel_id),
    })),
    favoriteExclusions: exclusions.map((row) => ({
      channelId: row.channel_id,
      categoryId: row.category_id,
    })),
    logoOverrides: overrides.map((row) => ({ channelKey: row.channel_key, url: row.url })),
    hiddenCountries: hidden.map((row) => row.name),
    settings,
    watchlist: watchlist.map((row) => ({ itemKey: row.item_key, addedMs: row.added_ms })),
    progress: progress.map((row) => ({
      itemKey: row.item_key,
      positionS: row.position_s,
      durationS: row.duration_s,
      updatedMs: row.updated_ms,
    })),
    followedSeries: followed.map(row => ({
      seriesKey: row.series_key, followedMs: row.followed_ms, seenEpisodes: row.seen_episodes,
      initializedMs: row.initialized_ms, episodes: episodesBySeries.get(row.series_key) ?? [],
    })),
    channelNames,
  };
}

export function serialiseBackup(backup: Backup): string {
  return JSON.stringify(backup, null, 2);
}

/**
 * Om kopien indeholder noget brugeren selv har skabt — favoritter, grupper,
 * egne logoer, skjulte lande, seneste-liste eller afspilningsfremdrift.
 *
 * Bruges til at afvise at LAEGGE en tom kopi op i skyen: paa en ny boks, hvor
 * intet er sat op endnu, ville en upload ellers overskrive den gode kopi der
 * ligger i forvejen med en tom — og saa er favoritterne vaek for altid. En ny
 * boks skal kunne gemme kodeordet og HENTE, uden at en tom kopi gaar op foerst.
 */
export function backupHasUserData(backup: Backup): boolean {
  return (
    backup.favorites.length > 0 ||
    (backup.favoriteGroups?.length ?? 0) > 0 ||
    backup.logoOverrides.length > 0 ||
    backup.hiddenCountries.length > 0 ||
    backup.watchlist.length > 0 ||
    backup.progress.length > 0 ||
    (backup.followedSeries?.length ?? 0) > 0
  );
}

/** Laeser en fil. Kaster med en besked der kan vises, naar det ikke er en sikkerhedskopi. */
export function parseBackup(text: string): Backup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Filen er ikke en sikkerhedskopi fra NorStream.');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Filen er ikke en sikkerhedskopi fra NorStream.');
  }
  const candidate = parsed as Partial<Backup>;
  if (candidate.app !== 'norstream' || typeof candidate.version !== 'number') {
    throw new Error('Filen er ikke en sikkerhedskopi fra NorStream.');
  }
  if (candidate.version > BACKUP_VERSION) {
    throw new Error('Sikkerhedskopien er fra en nyere udgave af appen.');
  }
  const followedSeries = readFollowedSeries(candidate.followedSeries);
  return {
    app: 'norstream',
    version: candidate.version,
    exportedMs: typeof candidate.exportedMs === 'number' ? candidate.exportedMs : 0,
    sources: Array.isArray(candidate.sources) ? candidate.sources : [],
    favorites: Array.isArray(candidate.favorites) ? candidate.favorites : [],
    favoriteGroups: Array.isArray(candidate.favoriteGroups) ? candidate.favoriteGroups : [],
    favoriteExclusions: Array.isArray(candidate.favoriteExclusions) ? candidate.favoriteExclusions : [],
    logoOverrides: Array.isArray(candidate.logoOverrides) ? candidate.logoOverrides : [],
    hiddenCountries: Array.isArray(candidate.hiddenCountries) ? candidate.hiddenCountries : [],
    settings:
      typeof candidate.settings === 'object' && candidate.settings !== null ? candidate.settings : {},
    watchlist: Array.isArray(candidate.watchlist) ? candidate.watchlist : [],
    progress: Array.isArray(candidate.progress) ? candidate.progress : [],
    ...(followedSeries === undefined ? {} : { followedSeries }),
    channelNames:
      typeof candidate.channelNames === 'object' && candidate.channelNames !== null
        ? (candidate.channelNames as Record<string, string>)
        : {},
    ...(candidate.synced === true ? { synced: true } : {}),
  };
}

export interface RestoreResult {
  favorites: number;
  logoOverrides: number;
  hiddenCountries: number;
  settings: number;
  watchlist: number;
  progress: number;
  /** Kilder i kopien der ikke findes paa denne installation. Deres ting blev sprunget over. */
  missingSources: string[];
  /** Noeglerne for de logoer brugeren selv har valgt, saa filerne kan hentes om. */
  overrideKeys: string[];
}

/**
 * Laegger kopien ind. Favoritter, fravalg, egne logoer og skjulte lande
 * **erstattes** — en gendannelse skal give det kopien viser, ikke en
 * blanding. "Min liste" og fremdrift laegges oveni; der er intet at miste.
 */
export interface RestoreOptions {
  /**
   * Find de samme kanaler igen paa **navn** naar panelet er et andet (id'erne
   * passer ikke). Saa foelger favoritter, grupper og egne logoer med til en
   * anden fil — en 1:1 kopi. Uden den springes det der hoerer til et ukendt
   * panel bare over (som foer).
   */
  matchByName?: boolean;
  /**
   * Fremdrift i film og afsnit: behold den lokale naar den er nyere end
   * kopiens (synkronisering mellem enheder, v340). Uden den vinder kopien.
   */
  mergeProgress?: boolean;
}

export async function restoreBackup(
  db: SqlDatabase,
  backup: Backup,
  options: RestoreOptions = {},
): Promise<RestoreResult> {
  invalidateEpgTiming(db);
  try {
    return await restoreBackupData(db, backup, options);
  } finally {
    // Ogsaa en delvis eller fejlet gendannelse maa afvise aeldre svar.
    invalidateEpgTiming(db);
  }
}

async function restoreBackupData(
  db: SqlDatabase,
  backup: Backup,
  options: RestoreOptions,
): Promise<RestoreResult> {
  const current = await db.getAllAsync<{ id: string; url: string; username: string | null }>(
    'SELECT id, url, username FROM sources',
  );
  const idMap = new Map<string, string>();
  const missingSources: string[] = [];
  for (const old of backup.sources) {
    const match = current.find(
      (source) => sameUrl(source.url, old.url) && (source.username ?? '') === (old.username ?? ''),
    );
    if (match === undefined) missingSources.push(old.name);
    else idMap.set(old.id, match.id);
  }
  // En kopi fra den samme installation: id'erne er de samme, og kilder der
  // ikke stod i kopien (eller staar der uden match) beholder deres egne.
  for (const source of current) if (!idMap.has(source.id)) idMap.set(source.id, source.id);

  // Land+navn -> kanal-noegle for boksens egne kanaler, til at finde de samme
  // kanaler igen paa et andet panel. **Landet skal med:** det rensede navn
  // rummer det ikke ("DNK| DR1 HD" og "SWE| DR1" bliver begge "dr1"), saa uden
  // landet kunne en dansk favorit blive gendannet paa en svensk kanal med samme
  // navn. Foerste kanal med et givet land+navn vinder. `keyOnlyMap` er en
  // reserve: er navnet entydigt i hele boksen (praecis én kanal), kan det
  // matches ogsaa uden land — men aldrig naar det ville vaere et gaet.
  let nameMap: Map<string, string> | null = null;
  let keyOnlyMap: Map<string, string> | null = null;
  if (options.matchByName === true) {
    nameMap = new Map();
    keyOnlyMap = new Map();
    const counts = new Map<string, number>();
    const firstByKey = new Map<string, string>();
    const channels = await db.getAllAsync<{ id: string; name: string; country: string }>(
      'SELECT id, name, country FROM channels',
    );
    for (const channel of channels) {
      const key = normaliseChannelName(channel.name);
      if (key.length === 0) continue;
      const composite = `${channel.country ?? ''}\u0000${key}`;
      if (!nameMap.has(composite)) nameMap.set(composite, channel.id);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!firstByKey.has(key)) firstByKey.set(key, channel.id);
    }
    for (const [key, id] of firstByKey) {
      if (counts.get(key) === 1) keyOnlyMap.set(key, id);
    }
  }
  const backupNames = backup.channelNames ?? {};

  /** Kun kilde-id'et byttes (kategorier kan ikke matches paa navn). */
  const remap = (key: string): string | null => {
    const separator = key.indexOf(':');
    if (separator === -1) return null;
    const target = idMap.get(key.slice(0, separator));
    return target === undefined ? null : `${target}${key.slice(separator)}`;
  };

  /** Som `remap`, men falder tilbage til at finde kanalen paa land+navn (anden fil). */
  const remapChannel = (key: string): string | null => {
    const byId = remap(key);
    if (byId !== null) return byId;
    if (nameMap === null || keyOnlyMap === null) return null;
    const name = backupNames[key];
    if (name === undefined) return null;
    const nkey = normaliseChannelName(name);
    if (nkey.length === 0) return null;
    // Landet udledes af det gemte navns eget praefiks ("DNK| ..."). Rammer det
    // en kanal med samme land+navn, er det den. Ellers kun hvis navnet er
    // entydigt i boksen — aldrig et gaet paa tvaers af lande.
    const country = deriveCountryLoose(name)?.code ?? '';
    const exact = nameMap.get(`${country}\u0000${nkey}`);
    if (exact !== undefined) return exact;
    return keyOnlyMap.get(nkey) ?? null;
  };

  const result: RestoreResult = {
    favorites: 0,
    logoOverrides: 0,
    hiddenCountries: 0,
    settings: 0,
    watchlist: 0,
    progress: 0,
    missingSources,
    overrideKeys: [],
  };

  await db.runAsync('DELETE FROM favorites');
  await db.runAsync('DELETE FROM favorite_exclusions');
  let position = 0;
  for (const favorite of backup.favorites) {
    const channelId = remapChannel(favorite.channelId);
    if (channelId === null) continue;
    const categoryId =
      favorite.sourceCategoryId === null ? null : remap(favorite.sourceCategoryId);
    await db.runAsync(
      `INSERT OR REPLACE INTO favorites (channel_id, source_category_id, match_key, country, position)
       VALUES (?, ?, (SELECT match_key FROM channels WHERE id = ?),
               (SELECT country FROM channels WHERE id = ?), ?)`,
      [channelId, categoryId, channelId, channelId, position],
    );
    position += 1;
    result.favorites += 1;
  }
  await db.runAsync('DELETE FROM favorite_group_members');
  await db.runAsync('DELETE FROM favorite_groups');
  for (const group of backup.favoriteGroups ?? []) {
    if (typeof group.id !== 'string' || typeof group.name !== 'string') continue;
    await db.runAsync('INSERT OR REPLACE INTO favorite_groups (id, name, position) VALUES (?, ?, ?)', [
      group.id,
      group.name,
      typeof group.position === 'number' ? group.position : 0,
    ]);
    for (const raw of Array.isArray(group.channelIds) ? group.channelIds : []) {
      const channelId = typeof raw === 'string' ? remapChannel(raw) : null;
      if (channelId === null) continue;
      await db.runAsync('INSERT OR IGNORE INTO favorite_group_members (group_id, channel_id) VALUES (?, ?)', [group.id, channelId]);
    }
  }
  for (const exclusion of backup.favoriteExclusions) {
    const channelId = remap(exclusion.channelId);
    const categoryId = remap(exclusion.categoryId);
    if (channelId === null || categoryId === null) continue;
    await db.runAsync(
      'INSERT OR REPLACE INTO favorite_exclusions (channel_id, category_id) VALUES (?, ?)',
      [channelId, categoryId],
    );
  }

  await db.runAsync('DELETE FROM logo_overrides');
  for (const override of backup.logoOverrides) {
    const channelKey = remapChannel(override.channelKey);
    if (channelKey === null || typeof override.url !== 'string') continue;
    await db.runAsync('INSERT OR REPLACE INTO logo_overrides (channel_key, url) VALUES (?, ?)', [
      channelKey,
      override.url,
    ]);
    result.overrideKeys.push(channelKey);
    result.logoOverrides += 1;
  }

  await db.runAsync('DELETE FROM hidden_countries');
  for (const name of backup.hiddenCountries) {
    if (typeof name !== 'string') continue;
    await db.runAsync('INSERT OR IGNORE INTO hidden_countries (name) VALUES (?)', [name]);
    result.hiddenCountries += 1;
  }

  for (const [key, value] of Object.entries(backup.settings)) {
    if (typeof value !== 'string') continue;
    let target: string | null = key;
    const scoped = SCOPED_SETTING_PREFIXES.find((prefix) => key.startsWith(prefix));
    if (scoped !== undefined) {
      const mapped = idMap.get(key.slice(scoped.length));
      target = mapped === undefined ? null : `${scoped}${mapped}`;
    } else if (!SETTING_KEYS.includes(key)) {
      target = null;
    }
    if (target === null) continue;
    await db.runAsync(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [target, value],
    );
    result.settings += 1;
  }

  for (const entry of backup.watchlist) {
    const itemKey = remap(entry.itemKey);
    if (itemKey === null) continue;
    await db.runAsync('INSERT OR REPLACE INTO vod_watchlist (item_key, added_ms) VALUES (?, ?)', [
      itemKey,
      typeof entry.addedMs === 'number' ? entry.addedMs : Date.now(),
    ]);
    result.watchlist += 1;
  }
  for (const entry of backup.progress) {
    const itemKey = remap(entry.itemKey);
    if (itemKey === null || typeof entry.positionS !== 'number') continue;
    if (options.mergeProgress === true) {
      const existing = await db.getFirstAsync<{ updated_ms: number }>('SELECT updated_ms FROM vod_progress WHERE item_key = ?', [itemKey]);
      const incoming = typeof entry.updatedMs === 'number' ? entry.updatedMs : 0;
      if (existing !== null && existing !== undefined && existing.updated_ms >= incoming) continue;
    }
    await db.runAsync(
      `INSERT OR REPLACE INTO vod_progress (item_key, position_s, duration_s, updated_ms)
       VALUES (?, ?, ?, ?)`,
      [
        itemKey,
        entry.positionS,
        typeof entry.durationS === 'number' ? entry.durationS : null,
        typeof entry.updatedMs === 'number' ? entry.updatedMs : Date.now(),
      ],
    );
    result.progress += 1;
  }

  const followedSeries = readFollowedSeries(backup.followedSeries);
  if (followedSeries !== undefined) {
    const sourceIds = new Set(backup.sources.map(source => idMap.get(source.id)).filter((id): id is string => id !== undefined));
    await restoreFollowedSeries(db, followedSeries, sourceIds, remap, options.mergeProgress === true);
  }

  return result;
}

function sameUrl(a: string, b: string): boolean {
  const norm = (url: string): string => url.trim().replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

const MAX_DATE_MS = 8_640_000_000_000_000;
function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_DATE_MS;
}
function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** En aeldre eller beskadiget kopi maa ikke ligne en bevidst tom foelgeliste. */
function readFollowedSeries(value: unknown): BackupFollowedSeries[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows = new Map<string, BackupFollowedSeries>();
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    const row = raw as Partial<BackupFollowedSeries>;
    if (typeof row.seriesKey !== 'string' || row.seriesKey.length > 1024 || row.seriesKey.indexOf(':') < 1
        || row.seriesKey.endsWith(':')
        || !timestamp(row.followedMs) || !nonnegativeInteger(row.seenEpisodes)
        || (row.initializedMs !== null && !timestamp(row.initializedMs)) || !Array.isArray(row.episodes)) continue;
    const episodes = new Map<string, BackupFollowedSeries['episodes'][number]>();
    for (const rawEpisode of row.episodes) {
      if (typeof rawEpisode !== 'object' || rawEpisode === null) continue;
      const episode = rawEpisode as Partial<BackupFollowedSeries['episodes'][number]>;
      if (!nonnegativeInteger(episode.season) || !nonnegativeInteger(episode.episode) || episode.episode === 0
          || !timestamp(episode.firstSeenMs) || (episode.acknowledgedMs !== null && !timestamp(episode.acknowledgedMs))) continue;
      episodes.set(`${episode.season}:${episode.episode}`, {
        season: episode.season, episode: episode.episode, firstSeenMs: episode.firstSeenMs, acknowledgedMs: episode.acknowledgedMs,
      });
    }
    rows.set(row.seriesKey, {
      seriesKey: row.seriesKey, followedMs: row.followedMs, seenEpisodes: row.seenEpisodes,
      initializedMs: row.initializedMs, episodes: [...episodes.values()],
    });
  }
  return value.length > 0 && rows.size === 0 ? undefined : [...rows.values()];
}

/** Kun kilder der genkendes i kopien erstattes. Andre lokale kilder bevares. */
async function restoreFollowedSeries(
  db: SqlDatabase,
  entries: BackupFollowedSeries[],
  sourceIds: ReadonlySet<string>,
  remap: (key: string) => string | null,
  merge: boolean,
): Promise<void> {
  const mapped = entries.flatMap(entry => {
    const seriesKey = remap(entry.seriesKey);
    return seriesKey !== null && sourceIds.has(seriesKey.slice(0, seriesKey.indexOf(':'))) ? [{ ...entry, seriesKey }] : [];
  });
  // Ukendte kilder er ikke en instruktion om at slette noget paa boksen.
  if (sourceIds.size === 0 || (entries.length > 0 && mapped.length === 0)) return;
  await withTransaction(db, async () => {
    if (!merge) {
      const encoded = JSON.stringify([...sourceIds]);
      for (const table of ['followed_episode_state', 'followed_series_state', 'followed_series']) {
        await db.runAsync(`DELETE FROM ${table}
          WHERE substr(series_key,1,instr(series_key,':')-1) IN (SELECT value FROM json_each(?))`, [encoded]);
      }
    }
    for (const entry of mapped) {
      await db.runAsync(
        `INSERT INTO followed_series(series_key,followed_ms,seen_episodes) VALUES(?,?,?)
         ON CONFLICT(series_key) DO UPDATE SET followed_ms=MIN(followed_series.followed_ms,excluded.followed_ms),
         seen_episodes=MAX(followed_series.seen_episodes,excluded.seen_episodes)`,
        [entry.seriesKey, entry.followedMs, entry.seenEpisodes],
      );
      if (entry.initializedMs !== null) await db.runAsync(
        `INSERT INTO followed_series_state(series_key,initialized_ms) VALUES(?,?)
         ON CONFLICT(series_key) DO UPDATE SET initialized_ms=MIN(followed_series_state.initialized_ms,excluded.initialized_ms)`,
        [entry.seriesKey, entry.initializedMs],
      );
      for (const episode of entry.episodes) await db.runAsync(
        `INSERT INTO followed_episode_state(series_key,season,episode,first_seen_ms,acknowledged_ms) VALUES(?,?,?,?,?)
         ON CONFLICT(series_key,season,episode) DO UPDATE SET first_seen_ms=MIN(followed_episode_state.first_seen_ms,excluded.first_seen_ms),
         acknowledged_ms=CASE WHEN followed_episode_state.acknowledged_ms IS NULL THEN excluded.acknowledged_ms
           WHEN excluded.acknowledged_ms IS NULL THEN followed_episode_state.acknowledged_ms
           ELSE MAX(followed_episode_state.acknowledged_ms,excluded.acknowledged_ms) END`,
        [entry.seriesKey, episode.season, episode.episode, episode.firstSeenMs, episode.acknowledgedMs],
      );
    }
  });
}
