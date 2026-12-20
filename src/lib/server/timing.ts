import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

/** Where one request spent its time: each SQL statement and each outside call, in order. */
type Spent = { sql: [string, number][]; fetch: [string, number][] };

const current = new AsyncLocalStorage<Spent>();

/** Runs `fn`, charging its time to the current request's SQL or outside-call total. */
export function timed<T>(kind: keyof Spent, label: string, fn: () => T): T {
	const spent = current.getStore();
	if (!spent) return fn();
	const start = performance.now();
	const done = () => spent[kind].push([label, performance.now() - start]);
	const r = fn();
	if (r instanceof Promise) return r.finally(done) as T;
	done();
	return r;
}

const sum = (xs: [string, number][]) => xs.reduce((t, [, ms]) => t + ms, 0);

/** Charges every outside call (Spotify, Last.fm, Deezer...) a request waits on to it, labelled by host. */
export function timeOutsideCalls() {
	const realFetch = globalThis.fetch;
	globalThis.fetch = (input, init) => {
		const url = input instanceof Request ? input.url : String(input);
		return timed('fetch', new URL(url, 'http://local').host, () => realFetch(input, init));
	};
}

/**
 * Times `respond` and adds a Server-Timing header with the request's total, SQL and outside-call time.
 * With TIMING_LOG set, also appends every statement and call to that file as one JSON line per request.
 */
export async function withTiming(path: string, respond: () => Promise<Response>): Promise<Response> {
	const spent: Spent = { sql: [], fetch: [] };
	const start = performance.now();
	const res = await current.run(spent, respond);
	const total = performance.now() - start;
	const header = `total;dur=${total.toFixed(1)}, sql;dur=${sum(spent.sql).toFixed(1)};desc="${spent.sql.length} queries", fetch;dur=${sum(spent.fetch).toFixed(1)};desc="${spent.fetch.length} calls"`;
	res.headers.set('server-timing', header);
	if (process.env.TIMING_LOG) appendFileSync(process.env.TIMING_LOG, JSON.stringify({ path, total, ...spent }) + '\n');
	return res;
}
