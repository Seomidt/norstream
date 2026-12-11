import { beforeEach, expect, it } from 'vitest';
import { allowedHomeText, buildHomeSnapshot, homeImage, homeSection } from './catalogue.js';
import { createTestDatabase } from '../../storage/testDb.js';
import { migrate } from '../../storage/schema.js';
import { addSource } from '../../storage/sources.js';
import { setTmdbApiKey } from '../../storage/settings.js';
import type { SqlDatabase } from '../../storage/types.js';
import type { TmdbFetch } from '../../sync/tmdb.js';
let db: SqlDatabase;
let source: string;
const now = 1794580000000;
beforeEach(async () => {
  db = createTestDatabase(); await migrate(db);
  source = (await addSource(db, { kind: 'xtream', name: 'Test', url: 'http://provider.test' })).id;
  await setTmdbApiKey(db, 'test');
  await db.runAsync(`INSERT INTO vod_items(key,source_id,item_id,kind,name,added_ms) VALUES(?,?,?,?,?,?)`, ['m',source,'1','movie','Nordlys',now]);
  await db.runAsync(`INSERT INTO vod_posters(item_key,tried_ms,tmdb_id,metadata_version) VALUES('m',?,42,1)`, [now]);
});
const fetcher = (data: unknown): TmdbFetch => async () => ({ ok: true, status: 200, json: async () => data, text: async () => '' });
const safe = { id: 42, adult: false, title: 'Nordlys', poster_path: '/safe.jpg', backdrop_path: '/wide.jpg', overview: 'Et eventyr mod nord', release_date: '2026-10-01' };
it('udelukker kategorier og titler med voksenindhold, og accepterer normale film', () => {
  for (const text of ['XXX', 'DK | Adult', '18+', 'porno film', 'Erotica', 'OnlyFans']) expect(allowedHomeText(text)).toBe(false);
  expect(allowedHomeText('Nordlys', 'DK | Film')).toBe(true);
});
it('tillader kun billeder paa TMDB, aldrig stream-login eller frie URLer', () => {
  expect(homeImage('/safe.jpg')).toBe('https://image.tmdb.org/t/p/w342/safe.jpg');
  for (const url of ['http://provider/user/pass', '//evil/image.jpg', '/../../x.jpg', null]) expect(homeImage(url)).toBeNull();
});
it('viser hverken ukendt klassifikation, adult=true eller forkert identitet', async () => {
  for (const data of [{...safe,adult:undefined},{...safe,adult:true},{...safe,id:99}]) {
    const result = await buildHomeSnapshot(db, fetcher(data), now);
    expect(result.newest).toEqual([]);
    await db.execAsync('DELETE FROM home_classifications');
  }
});
it('bruger egne aktive kilder, bevarer cache offline og sender ingen loginoplysninger til forsiden', async () => {
  const result = await buildHomeSnapshot(db, fetcher(safe), now);
  expect(result.newest[0]?.title).toBe('Nordlys');
  expect(JSON.stringify(result)).not.toMatch(/provider|api_key|username|password/);
  const offline = await buildHomeSnapshot(db, async () => { throw Error('offline'); }, now + 1000);
  expect(offline.newest).toEqual(result.newest);
  await db.runAsync('UPDATE sources SET enabled=0 WHERE id=?', [source]);
  expect((await buildHomeSnapshot(db, fetcher(safe), now)).newest).toEqual([]);
});
it('respekterer fjernelse fra Se videre uden at slette positionen', async () => {
  await db.runAsync('INSERT INTO vod_progress VALUES(?,?,?,?)', ['m',120,3600,now]);
  expect((await buildHomeSnapshot(db, fetcher(safe), now)).continuing).toHaveLength(1);
  await db.runAsync('INSERT INTO settings VALUES(?,?)', ['home_continue_hide:vod:m',String(now + 1)]);
  expect((await buildHomeSnapshot(db, fetcher(safe), now + 2)).continuing).toEqual([]);
  expect(await db.getFirstAsync('SELECT position_s FROM vod_progress')).toEqual({position_s:120});
});
it('beholder afsnittets identitet og position paa seriegenveje', async () => {
  await db.runAsync("UPDATE vod_items SET kind='series' WHERE key='m'");
  await db.runAsync(`INSERT INTO episodes(key,series_key,episode_id,season,episode,title) VALUES('ep','m','10',1,1,'Afsnit 1')`);
  await db.runAsync('INSERT INTO vod_progress VALUES(?,?,?,?)', ['ep',180,1800,now]);
  const result = await buildHomeSnapshot(db, fetcher({...safe,title:undefined,name:'Nordlys'}), now);
  expect(result.continuing[0]?.uri).toBe('norstream://vod/m?episode=ep');
  expect(result.continuing[0]?.progress).toBe(0.1);
  expect(result.continuing[0]?.remainingSeconds).toBe(1620);
});
it('netfejl og afbrudt klassifikation giver ingen ubekraeftede plakater', async () => {
  expect((await buildHomeSnapshot(db, async () => { throw Error('offline'); }, now)).newest).toEqual([]);
  expect((await buildHomeSnapshot(db, fetcher(safe), now, 24, () => false)).newest).toEqual([]);
});
it('parser kun vores kendte destinationslinks', () => {
  expect(homeSection('norstream://home/series')).toBe('series');
  expect(homeSection('norstream://home/settings')).toBe('settings');
  expect(homeSection('https://evil/home/movies')).toBeNull();
  expect(homeSection('norstream://home/movies?redirect=x')).toBeNull();
});
