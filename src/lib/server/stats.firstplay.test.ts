import { test, expect, beforeAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mulberry32 } from './mulberry32.js';

let s: typeof import('./stats.js');
let b: typeof import('./bans.js');
let dbm: typeof import('./db.js');
let m: typeof import('./ingest.js');

type Play = { user_id: number; track_id: number; album_id: number | null; artist_id: number; played_at: number; ms_played: number };
let plays: Play[] = [];
const bans = new Map<number, { track: Set<number>; album: Set<number>; artist: Set<number> }>();
const T0 = Date.parse('2024-01-01T00:00:00Z') / 1000;
const HOUR = 3600;

beforeAll(async () => {
	process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'trackerr-'));
	dbm = await import('./db.js');
	m = await import('./ingest.js');
	s = await import('./stats.js');
	b = await import('./bans.js');
	for (const id of [1, 2, 3]) dbm.run('INSERT INTO users (id, display_name, timezone, created_at) VALUES (?, ?, ?, 0)', id, `u${id}`, 'UTC');
	const r = mulberry32(7);
	const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
	const songs: { track: number; album: number | null; artist: number }[] = [];
	for (let a = 0; a < 6; a++) {
		const artist = m.upsertArtist(`Artist ${a}`);
		const album = a % 3 === 0 ? null : m.upsertAlbum(artist, `Album ${a}`);
		for (let t = 0; t < 4; t++) songs.push({ track: m.upsertTrack(artist, album, `Song ${a}.${t}`).id, album, artist });
	}
	for (let i = 0; i < 400; i++) {
		const song = pick(songs);
		const album = song.album !== null && r() < 0.2 ? null : song.album;
		dbm.run(
			"INSERT INTO plays (user_id, track_id, album_id, artist_id, played_at, ms_played, source) VALUES (?, ?, ?, ?, ?, ?, 'sync')",
			pick([1, 1, 2]),
			song.track,
			album,
			song.artist,
			T0 + Math.floor(r() * 60) * HOUR,
			pick([100_000, 200_000])
		);
	}
	plays = dbm.all('SELECT user_id, track_id, album_id, artist_id, played_at, ms_played FROM plays') as Play[];
	const ban = (user: number, kind: 'track' | 'album' | 'artist', id: number) => {
		expect(b.ban(user, kind, id)).toBe(true);
		const set = bans.get(user) ?? { track: new Set(), album: new Set(), artist: new Set() };
		set[kind].add(id);
		bans.set(user, set);
	};
	ban(1, 'track', songs[5].track);
	ban(1, 'album', songs[8].album!);
	ban(1, 'artist', songs[20].artist);
	ban(2, 'artist', songs[0].artist);
});

const hidden = (p: Play) => {
	const ban = bans.get(p.user_id);
	return !!ban && (ban.track.has(p.track_id) || ban.album.has(p.album_id ?? 0) || ban.artist.has(p.artist_id));
};
type Agg = { id: number; plays: number; ms: number; first: number; last: number };
function aggregate(rows: Play[], key: (p: Play) => number) {
	const out = new Map<number, Agg>();
	for (const p of rows) {
		const a = out.get(key(p)) ?? { id: key(p), plays: 0, ms: 0, first: Infinity, last: -Infinity };
		a.plays++;
		a.ms += p.ms_played;
		a.first = Math.min(a.first, p.played_at);
		a.last = Math.max(a.last, p.played_at);
		out.set(a.id, a);
	}
	return out;
}
type Scope = import('./stats.js').Scope;
const visible = (sc: Scope) => plays.filter((p) => sc.ids.includes(p.user_id) && !hidden(p));
const fresh = (sc: Scope, key: (p: Play) => number, rows = visible(sc)) =>
	[...aggregate(rows, key).values()].filter((a) => a.first >= sc.since && a.first < sc.until).map((a) => a.id);

function expectedNewArtists(sc: Scope, limit: number) {
	const ids = new Set(fresh(sc, (p) => p.artist_id));
	const inScope = visible(sc).filter((p) => p.played_at >= sc.since && p.played_at < sc.until && ids.has(p.artist_id));
	const rows = [...aggregate(inScope, (p) => p.artist_id).values()].sort((x, y) => y.plays - x.plays || y.ms - x.ms || x.id - y.id);
	return limit < 0 ? rows : rows.slice(0, limit);
}
function expectedFirstHeard(sc: Scope, limit: number, offset: number, artist?: number) {
	const rows = visible(sc).filter((p) => artist === undefined || p.artist_id === artist);
	const all = aggregate(rows, (p) => p.track_id);
	return fresh(sc, (p) => p.track_id, rows)
		.map((id) => all.get(id)!)
		.sort((x, y) => y.first - x.first || x.id - y.id)
		.slice(offset, offset + limit);
}
const pickRow = (r: Agg) => ({ id: r.id, plays: r.plays, ms: r.ms, first: r.first, last: r.last });

const scopes = () => {
	const out: Scope[] = [];
	for (const ids of [[1], [2], [1, 2], [1, 2, 3], [3]])
		for (const [from, to] of [[0, 60], [10, 20], [25, 26], [30, 60], [59, 61], [0, 1], [-5, 0], [12, 12]])
			out.push({ ids, since: from === 0 ? 0 : T0 + from * HOUR, until: T0 + to * HOUR, rankBy: 'plays', tz: 'UTC' });
	return out;
};

test('the fixture has ties, plays exactly at the scope start, plays without an album, and bans for two people', () => {
	const at = new Map<number, number>();
	for (const p of plays) at.set(p.played_at, (at.get(p.played_at) ?? 0) + 1);
	expect([...at.values()].some((n) => n > 3)).toBe(true);
	expect(plays.some((p) => p.played_at === T0 + 10 * HOUR)).toBe(true);
	expect(plays.some((p) => p.album_id === null)).toBe(true);
	expect(plays.filter(hidden).length).toBeGreaterThan(20);
	expect(new Set(plays.filter(hidden).map((p) => p.user_id))).toEqual(new Set([1, 2]));
});

test('newArtists and newArtistsIn count an artist only when its first visible play is in the scope', () => {
	let nonEmpty = 0;
	for (const sc of scopes()) {
		const all = expectedNewArtists(sc, -1);
		if (all.length) nonEmpty++;
		expect(s.newArtistsIn(sc), JSON.stringify(sc)).toBe(all.length);
		expect(s.newArtists(sc, -1).map(pickRow), JSON.stringify(sc)).toEqual(all);
		expect(s.newArtists(sc, 2).map(pickRow), JSON.stringify(sc)).toEqual(all.slice(0, 2));
	}
	expect(nonEmpty).toBeGreaterThan(5);
});

test('firstHeard and firstHeardCount list songs first played in the scope, newest first, with every visible play counted', () => {
	let nonEmpty = 0;
	const artists = [...new Set(plays.map((p) => p.artist_id))];
	for (const sc of scopes()) {
		const count = expectedFirstHeard(sc, Infinity, 0).length;
		if (count) nonEmpty++;
		expect(s.firstHeardCount(sc), JSON.stringify(sc)).toBe(count);
		for (const [limit, offset] of [[50, 0], [3, 0], [3, 3], [5, 7]])
			expect(s.firstHeard(sc, limit, offset).map(pickRow), JSON.stringify({ sc, limit, offset })).toEqual(expectedFirstHeard(sc, limit, offset));
		for (const a of artists) expect(s.firstHeard(sc, 50, 0, 'AND p.artist_id = ?', a).map(pickRow)).toEqual(expectedFirstHeard(sc, 50, 0, a));
	}
	expect(nonEmpty).toBeGreaterThan(10);
});

test('firstHeard lists songs first played in the same second by id, on every page', () => {
	for (const id of [4, 5]) dbm.run('INSERT INTO users (id, display_name, timezone, created_at) VALUES (?, ?, ?, 0)', id, `u${id}`, 'UTC');
	const artist = m.upsertArtist('Same Second');
	const ids = [0, 1, 2, 3].map((n) => m.upsertTrack(artist, null, `Same Second ${n}`).id);
	const at = T0 + 100 * HOUR;
	for (const [user, track] of [[5, ids[3]], [4, ids[1]], [5, ids[0]], [4, ids[2]]])
		dbm.run("INSERT INTO plays (user_id, track_id, album_id, artist_id, played_at, ms_played, source) VALUES (?, ?, NULL, ?, ?, 1000, 'sync')", user, track, artist, at);
	for (const since of [0, at]) {
		const sc: Scope = { ids: [4, 5], since, until: at + 1, rankBy: 'plays', tz: 'UTC' };
		expect(s.firstHeard(sc).map((r) => r.id)).toEqual(ids);
		expect([...s.firstHeard(sc, 2, 0), ...s.firstHeard(sc, 2, 2)].map((r) => r.id)).toEqual(ids);
	}
});

test('an all-time scope does not count a song or artist first played before 1970 as new', () => {
	for (const id of [6, 7]) dbm.run('INSERT INTO users (id, display_name, timezone, created_at) VALUES (?, ?, ?, 0)', id, `u${id}`, 'UTC');
	const artist = m.upsertArtist('Pre Epoch');
	const track = m.upsertTrack(artist, null, 'Pre Epoch Song').id;
	const later = Date.parse('2024-01-05T00:00:00Z') / 1000;
	for (const [user, at] of [[6, -60], [6, later], [7, later]])
		dbm.run("INSERT INTO plays (user_id, track_id, album_id, artist_id, played_at, ms_played, source) VALUES (?, ?, NULL, ?, ?, 1000, 'sync')", user, track, artist, at);
	const scope = (ids: number[]): Scope => ({ ids, since: 0, until: later + 1, rankBy: 'plays', tz: 'UTC' });
	const report = (sc: Scope) => [s.firstHeardCount(sc), s.firstHeard(sc).map((r) => r.id), s.newArtistsIn(sc), s.newArtists(sc).map((r) => r.id)];
	expect(report(scope([6]))).toEqual([0, [], 0, []]);
	expect(report(scope([7]))).toEqual([1, [track], 1, [artist]]);
});

test('a long banned history before the scope still lets a visible earlier play rule a song out', () => {
	dbm.run("INSERT INTO users (id, display_name, timezone, created_at) VALUES (8, 'u8', 'UTC', 0)");
	const artist = m.upsertArtist('Long Ban');
	const [banned, old, fresh] = ['Banned', 'Old', 'Fresh'].map((n) => m.upsertTrack(artist, null, `Long Ban ${n}`).id);
	expect(b.ban(8, 'track', banned)).toBe(true);
	const since = T0 + 200 * HOUR;
	const add = (track: number, at: number) =>
		dbm.run("INSERT INTO plays (user_id, track_id, album_id, artist_id, played_at, ms_played, source) VALUES (8, ?, NULL, ?, ?, 1000, 'sync')", track, artist, at);
	for (let i = 0; i < 1500; i++) add(banned, since - 2000 + i);
	add(old, since - 1);
	add(old, since + 10);
	add(fresh, since + 20);
	const sc: Scope = { ids: [8], since, until: since + HOUR, rankBy: 'plays', tz: 'UTC' };
	expect([s.firstHeardCount(sc), s.firstHeard(sc).map((r) => r.id), s.newArtistsIn(sc)]).toEqual([1, [fresh], 0]);
});
