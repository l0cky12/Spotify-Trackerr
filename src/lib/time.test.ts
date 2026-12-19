import { test, expect } from 'vitest';
import { formatListened, localizer, offsetAt, utcRanges } from './time.js';

test('per-day offset caching still lands on the right side of every DST change', () => {
	for (const tz of ['America/Chicago', 'Europe/London', 'Asia/Kolkata']) {
		const loc = localizer(tz);
		for (let ts = Date.UTC(2026, 0, 1) / 1000; ts < Date.UTC(2027, 0, 1) / 1000; ts += 1800) {
			expect(loc(ts).getTime() / 1000, `${tz} ${ts}`).toBe(ts + offsetAt(tz, ts));
		}
	}
});

test('auto time listened steps up a unit at 2 of the next one, so figures stay short', () => {
	const min = 60000, h = 60 * min, d = 24 * h, mo = 2629800000;
	const cases: [number, string][] = [
		[0, '0 min'],
		[47 * min, '47 min'],
		[119 * min, '119 min'],
		[119.7 * min, '2 hours'],
		[2.5 * h, '2.5 hours'],
		[14.4 * h, '14 hours'],
		[47 * h, '47 hours'],
		[48 * h, '2 days'],
		[3.24 * d, '3.2 days'],
		[59 * d, '59 days'],
		[60 * d, '2 months'],
		[14.2 * mo, '14 months'],
		[24 * mo, '2 years'],
		[30 * mo, '2.5 years']
	];
	for (const [ms, text] of cases) expect(formatListened(ms, 'auto'), `${ms} ms`).toBe(text);
});

test('a fixed time unit shows every figure in that unit', () => {
	expect(formatListened(36_000_000_000, 'hours')).toBe('10,000 hours');
	expect(formatListened(90 * 60000, 'minutes')).toBe('90 min');
	expect(formatListened(1.5 * 86400000, 'days')).toBe('1.5 days');
});

test('utcRanges covers exactly the moments whose local time falls in each stretch', () => {
	const days = (iso: string, n: number) => Array.from({ length: n }, (_, i) => Date.parse(iso) / 1000 + i * 86400);
	const months = (y: number) => Array.from({ length: 13 }, (_, i) => Date.UTC(y, i, 1) / 1000);
	const cases: [string, number[]][] = [
		['America/New_York', days('2026-03-05', 7)],
		['America/New_York', days('2026-10-29', 7)],
		['America/Santiago', months(2026)],
		['Asia/Kathmandu', months(2026)],
		['Australia/Lord_Howe', days('2026-04-02', 7)],
		// The wall clock falls back across midnight here, so a local day is two UTC stretches.
		['Asia/Tehran', days('2019-09-19', 6)],
		['America/St_Johns', days('2009-10-30', 5)]
	];
	let split = 0;
	for (const [tz, bounds] of cases) {
		const loc = localizer(tz);
		const rows = utcRanges(tz, bounds);
		split += rows.length - (bounds.length - 1);
		const bucket = (ts: number) => {
			const t = loc(ts).getTime() / 1000;
			const i = bounds.findIndex((b, i) => b <= t && t < bounds[i + 1]);
			return i < 0 || i === bounds.length - 1 ? -1 : i;
		};
		const probes = rows.flatMap(([, a, b]) => [a - 1, a, b - 1, b]);
		for (let ts = bounds[0] - 86400; ts < bounds.at(-1)! + 86400; ts += 900) probes.push(ts);
		for (const ts of probes) {
			const hit = rows.filter(([, a, b]) => a <= ts && ts < b).map(([i]) => i);
			const want = bucket(ts);
			expect(hit, `${tz} ${ts}`).toEqual(want < 0 ? [] : [want]);
		}
	}
	expect(split).toBeGreaterThan(0);
});
