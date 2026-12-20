// Times every page of a production build against a copy of a real database, or saves what each page's load
// returns so two versions can be compared. Run `npm run build` first, then:
//   BENCH_DB=<dir with trackerr.db and secret.key> npm run bench:pages            -> timings
//   BENCH_DB=... BENCH_MODE=golden BENCH_OUT=golden.json npm run bench:pages      -> each page's load data
//   BENCH_DB=... BENCH_MODE=vitals npm run bench:pages                            -> LCP in Chromium (needs `npx playwright install chromium`)
// The database is copied to a temp dir first, so the copy you point at is never written to.
// Nothing calls outside services and the clock starts at a fixed time (see preload.mjs).
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SRC = process.env.BENCH_DB;
if (!SRC) throw new Error('Set BENCH_DB to a directory holding a copy of trackerr.db and secret.key.');
const MODE = process.env.BENCH_MODE ?? 'time';
const RUNS = Number(process.env.BENCH_RUNS ?? 20);
const COLD_RUNS = Number(process.env.BENCH_COLD_RUNS ?? RUNS);
const ONLY = process.env.BENCH_ROUTES?.split(',');
const OUT = process.env.BENCH_OUT ?? `bench-pages-${MODE}.json`;
const PORT = Number(process.env.BENCH_PORT ?? 4180);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'bench-session';

const dir = mkdtempSync(join(tmpdir(), 'bench-pages-'));
mkdirSync(join(dir, 'uploads'));
copyFileSync(join(SRC, 'trackerr.db'), join(dir, 'trackerr.db'));
if (existsSync(join(SRC, 'secret.key'))) copyFileSync(join(SRC, 'secret.key'), join(dir, 'secret.key'));
const timingLog = join(dir, 'timing.jsonl');

// Sign in as the person with the most plays, and open their most-played song, album, artist and genre.
const db = new DatabaseSync(join(dir, 'trackerr.db'));
const one = (sql, ...p) => db.prepare(sql).get(...p);
const user = one('SELECT user_id id, COUNT(*) n FROM plays GROUP BY user_id ORDER BY n DESC LIMIT 1');
db.prepare('INSERT OR REPLACE INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
	createHash('sha256').update(TOKEN).digest('hex'),
	user.id,
	4102444800
);
const most = (col) => one(`SELECT ${col} id FROM plays WHERE user_id = ? AND ${col} IS NOT NULL GROUP BY ${col} ORDER BY COUNT(*) DESC LIMIT 1`, user.id).id;
const [artist, album, track] = ['artist_id', 'album_id', 'track_id'].map(most);
const genre = one('SELECT g.genre FROM plays p JOIN artist_genres g ON g.artist_id = p.artist_id WHERE p.user_id = ? GROUP BY g.genre ORDER BY COUNT(*) DESC LIMIT 1', user.id)?.genre;
const year = new Date(Number(process.env.BENCH_NOW ?? Date.parse('2026-12-19T12:00:00Z'))).getUTCFullYear();
db.close();

const ROUTES = [
	'/', '/?range=all',
	'/top/track', '/top/track?range=all', '/top/artist?range=all', '/top/album?range=all', '/top/charts',
	'/history', '/discover', '/people', '/playlists', '/shows', '/settings', '/reports', `/reports?period=${year}`, `/reports/pdf?period=${year}`,
	`/wrapped/${year}`, `/artist/${artist}`, `/album/${album}`, `/track/${track}`,
	...(genre ? [`/genre/${encodeURIComponent(genre)}`] : []),
	`/api/now-playing?user=${user.id}`
].filter((r) => !ONLY || ONLY.includes(r));

let server;
async function start() {
	server = spawn(process.execPath, ['--import', './scripts/bench-pages/preload.mjs', 'server.js'], {
		env: { ...process.env, NODE_ENV: 'production', DATA_DIR: dir, PORT: String(PORT), ALLOWED_HOSTS: BASE, TIMING_LOG: timingLog },
		stdio: ['ignore', 'ignore', 'inherit']
	});
	for (let i = 0; i < 200; i++) {
		if (await fetch(`${BASE}/login`).then((r) => r.ok, () => false)) return;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error('Server did not start');
}
async function stop() {
	const exited = new Promise((r) => server.once('exit', r));
	server.kill();
	await exited;
}

// The data a client-side navigation fetches: the route's load output, serialized by SvelteKit.
const dataUrl = (route) => {
	const u = new URL(route, BASE);
	u.pathname = u.pathname.replace(/\/?$/, '/__data.json');
	return u.href;
};
const isPdf = (route) => route.startsWith('/reports/pdf');
const isPage = (route) => !route.startsWith('/api/') && !isPdf(route);
// pdfkit stamps each file with the creation time (an indirect `(D:...)` string object) and an ID derived from it, so drop both before hashing.
const pdfHash = (body) => createHash('sha256').update(body.toString('latin1').replace(/\(D:\d{14}[^)]*\)/g, '').replace(/\/ID \[<[0-9a-f]+> <[0-9a-f]+>\]/i, '')).digest('hex');

async function hit(url) {
	const t = performance.now();
	const res = await fetch(url, { headers: { cookie: `session=${TOKEN}` }, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
	const body = Buffer.from(await res.arrayBuffer());
	return { ms: performance.now() - t, status: res.status, bytes: body.length, body, timing: res.headers.get('server-timing') };
}

const pct = (xs, p) => {
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const stat = (xs) => ({ n: xs.length, median: pct(xs, 50), p95: pct(xs, 95), min: Math.min(...xs), max: Math.max(...xs) });

if (MODE === 'golden') {
	await start();
	const out = {};
	for (const route of ROUTES) {
		const r = await hit(isPage(route) ? dataUrl(route) : `${BASE}${route}`).catch((e) => {
			throw new Error(`${route}: ${e.message}`);
		});
		out[route] = { status: r.status, body: isPdf(route) ? pdfHash(r.body) : r.body.toString('utf8') };
	}
	await stop();
	writeFileSync(OUT, JSON.stringify(out, null, 1));
	console.log(`Saved ${ROUTES.length} routes to ${OUT}`);
} else if (MODE === 'vitals') {
	// A fresh browser context per load, so every run pays for its JS, CSS, fonts and images like a first visit.
	// LCP is read from the page's own PerformanceObserver once the network goes quiet.
	const { chromium } = await import('playwright');
	const browser = await chromium.launch();
	await start();
	const pages = ROUTES.filter(isPage);
	const res = Object.fromEntries(pages.map((r) => [r, { lcp: [], ttfb: [], load: [] }]));
	for (let i = -1; i < RUNS; i++) {
		for (const route of pages) {
			const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
			await context.addCookies([{ name: 'session', value: TOKEN, url: BASE }]);
			const page = await context.newPage();
			await page.goto(`${BASE}${route}`, { waitUntil: 'networkidle', timeout: 60_000 });
			const v = await page.evaluate(
				() =>
					new Promise((done) => {
						const nav = performance.getEntriesByType('navigation')[0];
						new PerformanceObserver((list) => {
							const all = list.getEntries();
							done({ lcp: all.at(-1).startTime, ttfb: nav.responseStart, load: nav.loadEventEnd });
						}).observe({ type: 'largest-contentful-paint', buffered: true });
					})
			);
			if (i >= 0) for (const k of ['lcp', 'ttfb', 'load']) res[route][k].push(v[k]);
			await context.close();
		}
	}
	await stop();
	await browser.close();
	const out = { at: new Date().toISOString(), runs: RUNS, routes: Object.fromEntries(pages.map((r) => [r, { lcp: stat(res[r].lcp), ttfb: stat(res[r].ttfb), load: stat(res[r].load) }])) };
	writeFileSync(OUT, JSON.stringify(out, null, 1));
	const f = (x) => x.toFixed(0);
	console.log('route'.padEnd(28), 'LCP med/p95'.padStart(14), 'TTFB med'.padStart(9), 'load med'.padStart(9));
	for (const [route, r] of Object.entries(out.routes))
		console.log(route.slice(0, 28).padEnd(28), `${f(r.lcp.median)}/${f(r.lcp.p95)}`.padStart(14), f(r.ttfb.median).padStart(9), f(r.load.median).padStart(9));
	console.log(`Saved to ${OUT}`);
} else {
	const res = Object.fromEntries(ROUTES.map((r) => [r, { cold: [], warm: [], data: [], errors: 0, bytes: 0 }]));
	const ok = (r) => r.status >= 200 && r.status < 400;

	// Cold: the first request a route gets from a freshly started server, once per restart.
	for (let i = 0; i < COLD_RUNS; i++) {
		for (const route of ROUTES) {
			await start();
			const r = await hit(`${BASE}${route}`);
			res[route].cold.push(r.ms);
			if (!ok(r)) res[route].errors++;
			await stop();
		}
	}
	// Warm: one server, 3 unrecorded passes, then RUNS passes over every route in turn, full page then its data.
	rmSync(timingLog, { force: true });
	await start();
	for (let i = -3; i < RUNS; i++) {
		for (const route of ROUTES) {
			const r = await hit(`${BASE}${route}`);
			if (!ok(r)) res[route].errors++;
			res[route].bytes = r.bytes;
			if (i >= 0) res[route].warm.push(r.ms);
			if (isPage(route)) {
				const d = await hit(dataUrl(route));
				if (!ok(d)) res[route].errors++;
				if (i >= 0) res[route].data.push(d.ms);
			}
		}
	}
	await stop();

	// Where the server spent each warm full-page request: SQL statements and outside calls, from TIMING_LOG.
	const logged = readFileSync(timingLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
	const out = { at: new Date().toISOString(), runs: RUNS, coldRuns: COLD_RUNS, user: user.id, routes: {} };
	for (const route of ROUTES) {
		const entries = logged.filter((e) => e.path === route).sort((a, b) => a.total - b.total);
		const mid = entries[Math.floor(entries.length / 2)];
		const r = res[route];
		out.routes[route] = {
			cold: stat(r.cold), warm: stat(r.warm), data: r.data.length ? stat(r.data) : null, errors: r.errors, bytes: r.bytes,
			server: mid && {
				total: mid.total,
				sql: mid.sql.reduce((t, [, ms]) => t + ms, 0),
				queries: mid.sql.length,
				fetches: mid.fetch.length,
				slowest: [...mid.sql].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([sql, ms]) => [Math.round(ms * 10) / 10, sql.replace(/\s+/g, ' ').slice(0, 160)])
			}
		};
	}
	writeFileSync(OUT, JSON.stringify(out, null, 1));
	const f = (x) => (x == null ? '-' : x.toFixed(1));
	console.log('route'.padEnd(28), 'cold med/p95'.padStart(16), 'warm med/p95'.padStart(16), 'data med'.padStart(9), 'sql ms'.padStart(8), 'qs'.padStart(4), 'out'.padStart(4), 'err'.padStart(4), 'KB'.padStart(6));
	for (const [route, r] of Object.entries(out.routes))
		console.log(route.slice(0, 28).padEnd(28), `${f(r.cold.median)}/${f(r.cold.p95)}`.padStart(16), `${f(r.warm.median)}/${f(r.warm.p95)}`.padStart(16), f(r.data?.median).padStart(9), f(r.server?.sql).padStart(8), String(r.server?.queries ?? '-').padStart(4), String(r.server?.fetches ?? '-').padStart(4), String(r.errors).padStart(4), (r.bytes / 1024).toFixed(0).padStart(6));
	console.log(`Saved to ${OUT}`);
}
rmSync(dir, { recursive: true, force: true });
