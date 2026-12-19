import { test, expect, beforeAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// All-time stats read play_totals instead of plays (see source() in stats.ts). These tests recount every answer
// from the plays themselves after each kind of write, so any drift between the two shows up as a wrong stat.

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
	for (const id of [1, 2, 3, 4]) dbm.run("INSERT INTO users (id, display_name, timezone, created_at) VALUES (?, 'u', 'UTC', 0)", id);
});

/** The all-time scope the pages use: until is a second past now, so a play dated later is outside it. */
const allTime = (ids: number[], sort?: 'plays' | 'minutes' | 'last' | 'first') => ({ ids, since: 0, until: dbm.now() + 1, rankBy: 'plays' as const, tz: 'UTC', sort });

/** Every stat source() routes, recounted from plays in plain JS. */
function expected(ids: number[]) {
	const until = dbm.now() + 1;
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

function actual(ids: number[]) {
	const sc = allTime(ids);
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

/** Each sort orders the list by its own keys; ties may land in any order, so only the keys are compared. */
function expectOrdered(ids: number[]) {
	const keys = { plays: ['plays', 'ms'], minutes: ['ms', 'plays'], last: ['last', 'plays'], first: ['first', 'plays'] } as const;
	for (const sort of ['plays', 'minutes', 'last', 'first'] as const)
		for (const kind of KINDS) {
			const rows = s.top(kind, allTime(ids, sort), 100_000);
			const got = rows.map((r) => keys[sort].map((k) => r[k]));
			expect(got).toEqual([...got].sort((a, z) => z[0] - a[0] || z[1] - a[1]));
		}
}

function expectExact(label: string) {
	for (const ids of [[1], [2], [1, 2, 3], [4]]) expect(actual(ids), `${label}, users ${ids}`).toEqual(expected(ids));
}

function rng(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

test('all-time stats stay exact through every kind of write to plays', () => {
	const r = rng(7);
	const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
	const when = () => (r() < 0.07 ? dbm.now() + 1 + Math.floor(r() * 30 * DAY) : START + Math.floor(r() * 4 * 365 * DAY));
	const names = () => ({ artist: pick(['Alpha', 'Beta', 'Gamma']), album: pick(['', 'One', 'Two']), title: pick(['Song A', 'Song B', 'Song C']) });
	const anyPlay = () => pick(dbm.all('SELECT id, user_id, track_id, artist_id FROM plays') as Play[]);
	const ops: Record<string, () => void> = {
		insert() {
			const n = names();
			const artistId = m.upsertArtist(n.artist);
			const albumId = n.album ? m.upsertAlbum(artistId, n.album) : null;
			// Some songs start without a length, so their Takeout and scrobble plays are saved as 0 ms until one is learned.
			const track = m.upsertTrack(artistId, albumId, n.title, undefined, r() < 0.5 ? 200_000 : undefined);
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
		learnLength() {
			// Runs plays_fill_length, whose UPDATE of plays must reach play_totals through its own trigger.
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
	const weighted = Object.entries({ insert: 12, movePlay: 3, relinkOne: 3, relinkSong: 1, deleteOne: 2, deleteMany: 1, learnLength: 1, banOrUnban: 1, tag: 1 }).flatMap(([op, w]) =>
		new Array(w).fill(op)
	);
	expectExact('empty');
	for (let i = 0; i < 400; i++) {
		const op = pick(weighted);
		ops[op]();
		expectExact(`step ${i} (${op})`);
	}
	expectOrdered([1, 2, 3]);
	// The run covered what it means to: future plays, 0 ms plays that later learned a length, bans and empty albums.
	expect(dbm.get('SELECT COUNT(*) n FROM plays WHERE played_at > ?', dbm.now())!.n).toBeGreaterThan(0);
	expect(dbm.get("SELECT COUNT(*) n FROM plays WHERE source IN ('takeout', 'scrobble') AND ms_played > 0")!.n).toBeGreaterThan(0);
	expect(dbm.get('SELECT COUNT(*) n FROM plays WHERE album_id IS NULL')!.n).toBeGreaterThan(0);
	expect(dbm.get('SELECT COUNT(*) n FROM bans')!.n).toBeGreaterThan(0);

	// Deleting a person deletes their plays, and their totals with them.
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
	// Moved into the past, it counts.
	const future = dbm.get('SELECT id FROM plays WHERE user_id = 4 AND played_at > ?', dbm.now())!.id;
	p.setPlayedAt(4, future, START + DAY);
	expect(s.top('track', allTime([4])).map((x) => [x.plays, x.first, x.last])).toEqual([[2, START, START + DAY]]);
	expectExact('after the future play moved back');
});

test('the database is rebuilt when play_totals or its triggers are missing or stale', async () => {
	const want = expected([1, 3]);
	// Another process (an older version of the app, say) left a trigger out and the table wrong.
	const other = new DatabaseSync(join(dir, 'trackerr.db'));
	other.exec('DROP TRIGGER play_totals_delete; UPDATE play_totals SET plays = plays + 5');
	other.close();
	vi.resetModules();
	dbm = await import('./db.js');
	s = await import('./stats.js');
	p = await import('./plays.js');
	expect(actual([1, 3])).toEqual(want);
	// And it keeps up again: deletes reach the totals.
	const x = dbm.get('SELECT id, user_id FROM plays WHERE user_id = 1 AND played_at < ?', dbm.now())!;
	p.deletePlay(x.user_id, x.id);
	expectExact('after a delete on the rebuilt table');

	// A start with everything in place changes nothing.
	vi.resetModules();
	dbm = await import('./db.js');
	s = await import('./stats.js');
	expectExact('after a plain restart');
});
