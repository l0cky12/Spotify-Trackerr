import { test, expect, beforeAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localizer } from '../time.js';

let s: typeof import('./stats.js');
let dbm: typeof import('./db.js');
let artist: number;

const T = (iso: string) => Date.parse(iso) / 1000;
const EDGES = {
	tehranDstEndsAtMidnight: '2019-09-21T19:00:00Z',
	kathmanduMonthEnd: '2023-11-30T18:00:00Z',
	newYorkSpringForward: '2024-03-10T07:00:00Z',
	newYorkFallBack: '2024-11-03T06:00:00Z',
	santiagoFallBack: '2025-04-06T03:00:00Z'
};
const TEHRAN_BY_HOUR_SAMPLED_OFFSET = { readsSep22: '2019-09-21T19:45:00Z', laterReadsSep21: '2019-09-21T20:10:00Z' };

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
		for (const edge of Object.values(EDGES))
			for (let ts = T(edge) - 48 * 3600 + 7; ts < T(edge) + 48 * 3600; ts += 3600 + 13) insert(1, ts);
		insert(2, T(TEHRAN_BY_HOUR_SAMPLED_OFFSET.readsSep22));
		insert(2, T(TEHRAN_BY_HOUR_SAMPLED_OFFSET.laterReadsSep21));
	});
});

const ZONES = ['UTC', 'America/New_York', 'America/Santiago', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'Asia/Tehran', 'America/St_Johns'];

test('plays per month match bucketing every play, zero months included', () => {
	for (const tz of ZONES) {
		const span = s.monthSpan([1], tz)!;
		const bucketedInJs = s.monthly([1], 'artist_id', artist, tz).months;
		expect(s.playsPerMonth([1], tz, span.first, span.last), tz).toEqual(bucketedInJs);
		expect(bucketedInJs.some((x) => !x.plays)).toBe(true);
		expect(s.monthsPlayed([1], tz, span.first, span.last), tz).toEqual(bucketedInJs.filter((x) => x.plays).map(({ y, m, label }) => ({ y, m, label })));
	}
});

test('streaks match the local days of every play', () => {
	const now = T('2025-04-07T12:00:00Z');
	for (const users of [[1], [2], [1, 2]]) {
		const plays = dbm.all(`SELECT played_at FROM plays WHERE user_id IN (${users})`).map((r) => r.played_at as number);
		for (const tz of ZONES) {
			const loc = localizer(tz);
			const days = plays.map((ts) => Math.floor(loc(ts).getTime() / 86400000));
			expect(s.streaks(users, tz, now), `${users} ${tz}`).toEqual(s.streaksFromDays(days, Math.floor(loc(now).getTime() / 86400000)));
		}
	}
	expect(s.streaks([2], 'Asia/Tehran', now).daysPlayed).toBe(2);
	expect(s.streaks([99], 'UTC', 0)).toEqual({ longest: null, current: null, daysPlayed: 0 });
});

test('a shared scope reads each play on a DST day once, not once per person', () => {
	const fallBack = T('2025-11-02T00:00:00Z');
	const users = Array.from({ length: 32 }, (_, i) => 101 + i);
	dbm.tx(() => {
		for (const user of users) {
			dbm.run("INSERT INTO users (id, display_name, timezone, created_at) VALUES (?, 'u', 'UTC', 0)", user);
			for (let j = 0; j < 48; j++)
				dbm.run("INSERT INTO plays (user_id, track_id, album_id, artist_id, played_at, ms_played, source) SELECT ?, id, NULL, artist_id, ?, 200000, 'import' FROM tracks LIMIT 1", user, fallBack + j * 1800);
		}
	});
	const plays = users.length * 48;
	const prepare = dbm.db.prepare.bind(dbm.db);
	let rowsRead = 0;
	dbm.db.prepare = (sql: string) => {
		const stmt = prepare(sql);
		const read = stmt.all.bind(stmt);
		stmt.all = (...p: any[]) => {
			const rows = read(...p);
			rowsRead += rows.length;
			return rows;
		};
		return stmt;
	};
	try {
		expect(s.streaks(users, 'America/New_York', fallBack + 86400).daysPlayed).toBe(2);
	} finally {
		dbm.db.prepare = prepare;
	}
	expect(rowsRead).toBeLessThan(2 * plays);
});
