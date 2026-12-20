import { describe, test, expect, beforeAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mulberry32 } from './mulberry32.js';

let dbm: typeof import('./db.js');
let m: typeof import('./ingest.js');
let s: typeof import('./stats.js');
let p: typeof import('./plays.js');
let b: typeof import('./bans.js');

const dir = mkdtempSync(join(tmpdir(), 'trackerr-'));
const DAY = 86400;
const START = Date.parse('2020-01-01T00:00:00Z') / 1000;
const KINDS = ['track', 'album', 'artist'] as const;
const COL = { track: 'track_id', album: 'album_id', artist: 'artist_id' } as const;
type Play = { id: number; user_id: number; track_id: number; album_id: number | null; artist_id: number; played_at: number; ms_played: number };

beforeAll(async () => {
	process.env.DATA_DIR = dir;
	dbm = await import('./db.js');
	m = await import('./ingest.js');
	s = await import('./stats.js');
	p = await import('./plays.js');
	b = await import('./bans.js');
	for (const id of [1, 2, 3, 4, 5, 6]) dbm.run("INSERT INTO users (id, display_name, timezone, created_at) VALUES (?, 'u', 'UTC', 0)", id);
});

const allTime = (ids: number[], sort?: 'plays' | 'minutes' | 'last' | 'first', until = dbm.now() + 1) => ({ ids, since: 0, until, rankBy: 'plays' as const, tz: 'UTC', sort });

function expected(ids: number[], until = dbm.now() + 1) {
	const bans = dbm.all('SELECT user_id, kind, item_id FROM bans') as { user_id: number; kind: string; item_id: number }[];
	const banned = (x: Play) =>
		bans.some((n) => n.user_id === x.user_id && n.item_id === { track: x.track_id, album: x.album_id ?? 0, artist: x.artist_id }[n.kind as 'track']);
	const plays = (dbm.all('SELECT * FROM plays') as Play[]).filter((x) => ids.includes(x.user_id) && x.played_at >= 0 && x.played_at < until && !banned(x));
	const sum = (rows: Play[]) => ({ plays: rows.length, ms: rows.reduce((t, x) => t + x.ms_played, 0) });
	const groupBy = <K>(rows: Play[], keyOf: (x: Play) => K) => {
		const g = new Map<K, Play[]>();
		for (const x of rows) g.set(keyOf(x), [...(g.get(keyOf(x)) ?? []), x]);
		return g;
	};
	const top = (kind: (typeof KINDS)[number]) =>
		[...groupBy(plays.filter((x) => x[COL[kind]] !== null), (x) => x[COL[kind]] as number)]
			.map(([id, rows]) => ({ id, ...sum(rows), first: Math.min(...rows.map((x) => x.played_at)), last: Math.max(...rows.map((x) => x.played_at)) }))
			.sort((a, z) => a.id - z.id);
	const genreOf = groupBy(dbm.all('SELECT artist_id, genre FROM artist_genres') as never[], (g: { artist_id: number }) => g.artist_id) as unknown as Map<number, { genre: string }[]>;
	const genreRows = new Map<string, { name: string; plays: number; ms: number }>();
	for (const x of plays)
		for (const { genre } of genreOf.get(x.artist_id) ?? []) {
			const r = genreRows.get(genre) ?? { name: genre, plays: 0, ms: 0 };
			r.plays++;
			r.ms += x.ms_played;
			genreRows.set(genre, r);
		}
	const yearOf = new Map((dbm.all('SELECT id, release_year FROM albums WHERE release_year IS NOT NULL') as { id: number; release_year: number }[]).map((a) => [a.id, a.release_year]));
	const years = groupBy(plays.filter((x) => yearOf.has(x.album_id!)), (x) => yearOf.get(x.album_id!)!);
	return {
		top: Object.fromEntries(KINDS.map((k) => [k, top(k)])),
		totals: { ...sum(plays), artists: new Set(plays.map((x) => x.artist_id)).size, tracks: new Set(plays.map((x) => x.track_id)).size },
		distinct: Object.fromEntries(KINDS.map((k) => [k, top(k).length])),
		genres: [...genreRows.values()].sort((a, z) => a.name.localeCompare(z.name)),
		covered: plays.filter((x) => genreOf.has(x.artist_id)).length,
		years: [...years].map(([year, rows]) => ({ year, plays: rows.length })).sort((a, z) => a.year - z.year)
	};
}

function actual(ids: number[], until = dbm.now() + 1) {
	const sc = allTime(ids, undefined, until);
	const g = s.genres(sc, 1000);
	return {
		top: Object.fromEntries(KINDS.map((k) => [k, s.top(k, sc, 100_000).map(({ id, plays, ms, first, last }) => ({ id, plays, ms, first, last })).sort((a, z) => a.id - z.id)])),
		totals: { ...s.totals(sc) },
		distinct: Object.fromEntries(KINDS.map((k) => [k, s.countDistinct(k, sc)])),
		genres: g.rows.map((r) => ({ ...r })).sort((a, z) => a.name.localeCompare(z.name)),
		covered: g.covered,
		years: s.releaseYears(sc).map((r) => ({ ...r }))
	};
}

function expectOrdered(ids: number[]) {
	const keys = { plays: ['plays', 'ms'], minutes: ['ms', 'plays'], last: ['last', 'plays'], first: ['first', 'plays'] } as const;
	for (const sort of ['plays', 'minutes', 'last', 'first'] as const)
		for (const kind of KINDS) {
			const rows = s.top(kind, allTime(ids, sort), 100_000);
			const got = rows.map((r) => keys[sort].map((k) => r[k]));
			expect(got).toEqual([...got].sort((a, z) => z[0] - a[0] || z[1] - a[1]));
		}
}

function expectExact(label: string, idSets = [[1], [2], [1, 2, 3], [4]]) {
	for (const ids of idSets) {
		const until = dbm.now() + 1;
		expect(actual(ids, until), `${label}, users ${ids}`).toEqual(expected(ids, until));
	}
}

test('all-time stats stay exact through every kind of write to plays', () => {
	const r = mulberry32(7);
	const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
	const when = () => (r() < 0.07 ? dbm.now() + 1 + Math.floor(r() * 30 * DAY) : START + Math.floor(r() * 4 * 365 * DAY));
	const names = () => ({ artist: pick(['Alpha', 'Beta', 'Gamma']), album: pick(['', 'One', 'Two']), title: pick(['Song A', 'Song B', 'Song C']) });
	const anyPlay = () => pick(dbm.all('SELECT id, user_id, track_id, artist_id FROM plays') as Play[]);
	const ops: Record<string, () => void> = {
		insert() {
			const n = names();
			const artistId = m.upsertArtist(n.artist);
			const albumId = n.album ? m.upsertAlbum(artistId, n.album) : null;
			const lengthIfKnown = r() < 0.5 ? 200_000 : undefined;
			const track = m.upsertTrack(artistId, albumId, n.title, undefined, lengthIfKnown);
			const source = pick(['import', 'sync', 'takeout', 'scrobble'] as const);
			const msPlayed = source === 'import' || source === 'sync' ? 1000 + Math.floor(r() * 300_000) : 0;
			m.insertPlay({ userId: pick([1, 1, 2, 3]), trackId: track.id, albumId, artistId, playedAt: when(), msPlayed, source, durationMs: track.durationMs });
		},
		movePlay() {
			const x = anyPlay();
			if (x) p.setPlayedAt(x.user_id, x.id, when());
		},
		relinkOne() {
			const x = anyPlay();
			if (x) p.relinkPlay(x.user_id, x.id, names());
		},
		relinkSong() {
			const x = anyPlay();
			if (x) p.relinkPlay(x.user_id, x.id, names(), true);
		},
		deleteOne() {
			const x = anyPlay();
			if (x) p.deletePlay(x.user_id, x.id);
		},
		deleteMany() {
			const x = anyPlay();
			if (!x) return;
			const from = when();
			p.deletePlays(x.user_id, r() < 0.5 ? { artistId: x.artist_id } : { since: from, until: from + 60 * DAY });
		},
		fillLength() {
			const t = pick(dbm.all('SELECT artist_id, name FROM tracks WHERE duration_ms IS NULL') as { artist_id: number; name: string }[]);
			if (t) m.upsertTrack(t.artist_id, null, t.name, undefined, 180_000);
		},
		banOrUnban() {
			const kind = pick(['track', 'album', 'artist'] as const);
			const id = pick(dbm.all(`SELECT id FROM ${kind}s`) as { id: number }[])?.id;
			const user = pick([1, 2, 3]);
			if (id !== undefined && !b.unban(user, kind, id)) b.ban(user, kind, id);
		},
		tag() {
			const a = pick(dbm.all('SELECT id FROM artists') as { id: number }[]);
			if (a) dbm.run('INSERT OR IGNORE INTO artist_genres (artist_id, genre) VALUES (?, ?)', a.id, pick(['rock', 'pop', 'jazz']));
			const al = pick(dbm.all('SELECT id FROM albums') as { id: number }[]);
			if (al) dbm.run('UPDATE albums SET release_year = ? WHERE id = ?', pick([1994, 1997, 2003]), al.id);
		}
	};
	const weighted = Object.entries({ insert: 12, movePlay: 3, relinkOne: 3, relinkSong: 1, deleteOne: 2, deleteMany: 1, fillLength: 1, banOrUnban: 1, tag: 1 }).flatMap(([op, w]) =>
		new Array(w).fill(op)
	);
	expectExact('empty');
	for (let i = 0; i < 400; i++) {
		const op = pick(weighted);
		ops[op]();
		expectExact(`step ${i} (${op})`);
	}
	expectOrdered([1, 2, 3]);
	expect(dbm.get('SELECT COUNT(*) n FROM plays WHERE played_at > ?', dbm.now())!.n).toBeGreaterThan(0);
	expect(dbm.get("SELECT COUNT(*) n FROM plays WHERE source IN ('takeout', 'scrobble') AND ms_played > 0")!.n).toBeGreaterThan(0);
	expect(dbm.get('SELECT COUNT(*) n FROM plays WHERE album_id IS NULL')!.n).toBeGreaterThan(0);
	expect(dbm.get('SELECT COUNT(*) n FROM bans')!.n).toBeGreaterThan(0);

	dbm.run('DELETE FROM users WHERE id = 2');
	expectExact('after deleting user 2');
	expect(s.totals(allTime([2]))).toEqual({ plays: 0, ms: 0, artists: 0, tracks: 0 });
}, 30_000);

test('a play dated after now stays out of all-time stats until its time comes', () => {
	const a = m.upsertArtist('Future Artist');
	const t = m.upsertTrack(a, null, 'Tomorrow', undefined, 100_000);
	const play = (playedAt: number) => m.insertPlay({ userId: 4, trackId: t.id, albumId: null, artistId: a, playedAt, msPlayed: 100_000, source: 'sync', durationMs: 100_000 });
	play(START);
	play(dbm.now() + DAY);
	expect(s.totals(allTime([4]))).toEqual({ plays: 1, ms: 100_000, artists: 1, tracks: 1 });
	expect(s.top('track', allTime([4])).map((x) => [x.plays, x.last])).toEqual([[1, START]]);
	const future = dbm.get('SELECT id FROM plays WHERE user_id = 4 AND played_at > ?', dbm.now())!.id;
	p.setPlayedAt(4, future, START + DAY);
	expect(s.top('track', allTime([4])).map((x) => [x.plays, x.first, x.last])).toEqual([[2, START, START + DAY]]);
	expectExact('after the future play moved back');
});

test('stats stay exact when the clock ticks between reading the expected and the actual numbers', () => {
	const a = m.upsertArtist('Boundary Artist');
	const t = m.upsertTrack(a, null, 'Any Second Now', undefined, 100_000);
	m.insertPlay({ userId: 4, trackId: t.id, albumId: null, artistId: a, playedAt: dbm.now() + 2, msPlayed: 100_000, source: 'sync', durationMs: 100_000 });
	let clock = Date.now();
	const ticking = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1000));
	try {
		expectExact('while the clock ticks', [[4]]);
	} finally {
		ticking.mockRestore();
	}
});

test('deleting one of two plays with a fractional length leaves exactly the other play', () => {
	const a = m.upsertArtist('Fraction Artist');
	const t = m.upsertTrack(a, null, 'Point One', undefined, 240_000);
	for (const [playedAt, msPlayed] of [[START, 232148.1], [START + DAY, 30000]])
		m.insertPlay({ userId: 5, trackId: t.id, albumId: null, artistId: a, playedAt, msPlayed, source: 'import', durationMs: 240_000 });
	const longer = dbm.get('SELECT id FROM plays WHERE user_id = 5 AND played_at = ?', START)!.id;
	p.deletePlay(5, longer);
	expect(s.top('track', allTime([5])).map((x) => x.ms)).toEqual([30000]);
	expectExact('after deleting the fractional play', [[5]]);
});

test('a fractional play keeps its exact length for duplicate checks, totals and edits', async () => {
	dbm.run("INSERT INTO users (id, display_name, timezone, created_at) VALUES (7, 'u', 'UTC', 0), (8, 'u', 'UTC', 0)");
	const a = m.upsertArtist('Exact Length Artist');
	const t = m.upsertTrack(a, null, 'Two Hundred Seconds');
	const play = (userId: number, playedAt: number, msPlayed: number, source: 'import' | 'takeout') =>
		m.insertPlay({ userId, trackId: t.id, albumId: null, artistId: a, playedAt, msPlayed, source, durationMs: null });
	expect(play(7, START, 200_499.6, 'import')).toBe(true);
	// 200.4996 s rounds to 200 s, so the window is 230 s and a Takeout play 231 s later is a separate play.
	expect(play(7, START + 231, 0, 'takeout')).toBe(true);

	expect(play(8, START, 29_999.6, 'import')).toBe(true);
	const { formatListened } = await import('../time.js');
	expect(formatListened(s.totals(allTime([8])).ms, 'auto')).toBe('0 min');

	expect(play(8, START + DAY, 30_000, 'import')).toBe(true);
	const fractional = dbm.get('SELECT id FROM plays WHERE user_id = 8 AND played_at = ?', START)!.id;
	p.setPlayedAt(8, fractional, START + 2 * DAY);
	expect(s.totals(allTime([8])).ms).toBe(59_999.6);
	p.deletePlay(8, fractional);
	expect(s.totals(allTime([8])).ms).toBe(30_000);
	expectExact('after moving and deleting a fractional play', [[7], [8]]);
});

describe('fractional play lengths add up the way the plays table does', () => {
	const sumOfPlays = (userId: number) => dbm.get('SELECT SUM(ms_played) ms FROM plays WHERE user_id = ?', userId)!.ms;
	let userId = 100;
	function playsOf(...lengths: number[]) {
		const id = ++userId;
		dbm.run("INSERT INTO users (id, display_name, timezone, created_at) VALUES (?, 'u', 'UTC', 0)", id);
		const a = m.upsertArtist('Float Artist');
		const t = m.upsertTrack(a, null, 'Float Song');
		const ids = lengths.map((msPlayed, i) => {
			m.insertPlay({ userId: id, trackId: t.id, albumId: null, artistId: a, playedAt: START + i * DAY, msPlayed, source: 'import', durationMs: null });
			return dbm.get('SELECT id FROM plays WHERE user_id = ? AND played_at = ?', id, START + i * DAY)!.id as number;
		});
		return { userId: id, ids };
	}

	test('deleting a whole play next to a fractional one', async () => {
		const { userId, ids } = playsOf(29_999.999999999996, 30_000);
		p.deletePlay(userId, ids[1]);
		const { formatListened } = await import('../time.js');
		expect(s.totals(allTime([userId])).ms).toBe(29_999.999999999996);
		expect(formatListened(s.top('track', allTime([userId]))[0].ms, 'auto')).toBe('0 min');
	});

	test('fractional plays sum to the same total whatever order they came in', () => {
		const { userId } = playsOf(10_000.3, 10_000.4, 9_999.3);
		expect(s.totals(allTime([userId])).ms).toBe(sumOfPlays(userId));
		expect(s.top('track', allTime([userId]))[0].ms).toBe(sumOfPlays(userId));
	});

	test('whole plays are exact again once the last fractional play is gone', () => {
		const { userId, ids } = playsOf(0.1, 0.2, 1000, 2000);
		for (const i of [2, 0, 1]) p.deletePlay(userId, ids[i]);
		expect(s.totals(allTime([userId])).ms).toBe(2000);
		expect(s.top('track', allTime([userId]))[0].ms).toBe(2000);
	});

	test('a banned fractional play leaves the whole visible plays to play_totals', () => {
		const { userId } = playsOf(1000, 2000);
		const a = m.upsertArtist('Banned Float Artist');
		const t = m.upsertTrack(a, null, 'Banned Float Song');
		m.insertPlay({ userId, trackId: t.id, albumId: null, artistId: a, playedAt: START, msPlayed: 0.1, source: 'import', durationMs: null });
		b.ban(userId, 'track', t.id);
		const read = vi.spyOn(dbm.db, 'prepare');
		expect(s.totals(allTime([userId])).ms).toBe(3000);
		expect(read.mock.calls.some(([sql]) => /SUM\(p\.plays\)[\s\S]*FROM play_totals/.test(sql))).toBe(true);
		read.mockRestore();
	});
});

test('a play with no album and a play on album -1 stay separate', () => {
	const a = m.upsertArtist('Negative Album Artist');
	dbm.run("INSERT INTO albums (id, artist_id, name, key) VALUES (-1, ?, 'Minus One', 'minus one')", a);
	const t = m.upsertTrack(a, null, 'Both Ways', undefined, 100_000);
	for (const [playedAt, albumId] of [[START, null], [START + DAY, -1]])
		m.insertPlay({ userId: 6, trackId: t.id, albumId, artistId: a, playedAt: playedAt!, msPlayed: 100_000, source: 'sync', durationMs: 100_000 });
	expect(s.top('album', allTime([6])).map((x) => [x.id, x.plays])).toEqual([[-1, 1]]);
	expectExact('with album -1 next to no album', [[6]]);
});

test('a missing play_totals table is rebuilt even when its triggers are current', async () => {
	const want = expected([1, 3]);
	const olderApp = new DatabaseSync(join(dir, 'trackerr.db'));
	const fractional = olderApp
		.prepare("INSERT INTO plays (user_id, track_id, album_id, artist_id, played_at, ms_played, source) SELECT user_id, track_id, album_id, artist_id, played_at + 1, 232148.1, 'import' FROM plays WHERE user_id = 5")
		.run();
	olderApp.exec('DROP TABLE play_totals');
	olderApp.close();
	vi.resetModules();
	dbm = await import('./db.js');
	s = await import('./stats.js');
	p = await import('./plays.js');
	expect(actual([1, 3])).toEqual(want);
	p.deletePlay(5, Number(fractional.lastInsertRowid));
	expect(s.top('track', allTime([5])).map((x) => x.ms)).toEqual([30000]);
	expectExact('after rebuilding the dropped table', [[1], [2], [1, 2, 3], [4], [5], [6]]);
});

test('the database is rebuilt when play_totals or its triggers are missing or stale', async () => {
	const want = expected([1, 3]);
	const olderApp = new DatabaseSync(join(dir, 'trackerr.db'));
	olderApp.exec('DROP TRIGGER play_totals_delete; UPDATE play_totals SET plays = plays + 5');
	olderApp.close();
	vi.resetModules();
	dbm = await import('./db.js');
	s = await import('./stats.js');
	p = await import('./plays.js');
	expect(actual([1, 3])).toEqual(want);
	const x = dbm.get('SELECT id, user_id FROM plays WHERE user_id = 1 AND played_at < ?', dbm.now())!;
	p.deletePlay(x.user_id, x.id);
	expectExact('after a delete on the rebuilt table');

	vi.resetModules();
	dbm = await import('./db.js');
	s = await import('./stats.js');
	expectExact('after a plain restart');
});
