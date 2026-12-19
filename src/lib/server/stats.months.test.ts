import { test, expect, beforeAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localizer } from '../time.js';

let s: typeof import('./stats.js');
let dbm: typeof import('./db.js');
let artist: number;

const T = (iso: string) => Date.parse(iso) / 1000;
// Plays an hour apart for two days either side of each moment, plus quiet months between: DST changes, a +05:45 month end, and
// Tehran's 2019 change at midnight, where the wall clock falls back across the day and month boundary.
const EDGES = ['2019-09-21T19:00:00Z', '2023-11-30T18:00:00Z', '2024-03-10T07:00:00Z', '2024-11-03T06:00:00Z', '2025-04-06T03:00:00Z'];

beforeAll(async () => {
	process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'trackerr-'));
	dbm = await import('./db.js');
	const m = await import('./ingest.js');
	s = await import('./stats.js');
	dbm.run("INSERT INTO users (id, display_name, timezone, created_at) VALUES (1, 'a', 'UTC', 0), (2, 'b', 'UTC', 0)");
	artist = m.upsertArtist('Edge');
	const track = m.upsertTrack(artist, null, 'Edge', undefined, 200_000).id;
	const insert = (user: number, ts: number) =>
		dbm.run("INSERT INTO plays (user_id, track_id, album_id, artist_id, played_at, ms_played, source) VALUES (?, ?, NULL, ?, ?, 200000, 'import')", user, track, artist, ts);
	dbm.tx(() => {
		for (const edge of EDGES)
			for (let ts = T(edge) - 48 * 3600 + 7; ts < T(edge) + 48 * 3600; ts += 3600 + 13) insert(1, ts);
		// In Tehran the first of these reads as 00:15 on 22 Sep and the second, later one as 23:40 on the 21st.
		insert(2, T('2019-09-21T19:45:00Z'));
		insert(2, T('2019-09-21T20:10:00Z'));
	});
});

const ZONES = ['UTC', 'America/New_York', 'America/Santiago', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'Asia/Tehran', 'America/St_Johns'];

test('plays per month match bucketing every play, zero months included', () => {
	for (const tz of ZONES) {
		const span = s.monthSpan([1], tz)!;
		// monthly() still buckets each play in JS: the reference.
		const want = s.monthly([1], 'artist_id', artist, tz).months;
		expect(s.playsPerMonth([1], tz, span.first, span.last), tz).toEqual(want);
		expect(want.some((x) => !x.plays)).toBe(true);
		expect(s.playsPerMonth([1], tz, span.first, span.last, true).map((x) => x.plays > 0), tz).toEqual(want.map((x) => x.plays > 0));
	}
});

test('streaks match the local days of every play', () => {
	const now = T('2025-04-07T12:00:00Z');
	for (const user of [1, 2]) {
		const plays = dbm.all('SELECT played_at FROM plays WHERE user_id = ?', user).map((r) => r.played_at as number);
		for (const tz of ZONES) {
			const loc = localizer(tz);
			const days = plays.map((ts) => Math.floor(loc(ts).getTime() / 86400000));
			expect(s.streaks([user], tz, now), `${user} ${tz}`).toEqual(s.streaksFromDays(days, Math.floor(loc(now).getTime() / 86400000)));
		}
	}
	expect(s.streaks([2], 'Asia/Tehran', now).daysPlayed).toBe(2);
	expect(s.streaks([99], 'UTC', 0)).toEqual({ longest: null, current: null, daysPlayed: 0 });
});
