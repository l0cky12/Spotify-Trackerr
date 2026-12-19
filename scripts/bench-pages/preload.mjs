// Loaded with `node --import` before server.js during page benchmarks (see scripts/bench-pages/run.mjs).
// The database copy holds real Spotify and Google credentials, so nothing may call out: background jobs stay
// off and every outside call fails at once (each one is still counted in the Server-Timing header).
// The clock starts at BENCH_NOW and then ticks, so two runs on the same database return the same stats.
// A frozen clock would hang code that waits for Date.now() to pass a deadline (the enrich rate-limit queue).
globalThis.__trackerrJobs = true;
globalThis.fetch = async () => new Response('Offline benchmark', { status: 503 });

const NOW = Number(process.env.BENCH_NOW ?? Date.parse('2026-12-19T12:00:00Z'));
const RealDate = Date;
const start = performance.now();
const now = () => NOW + Math.floor(performance.now() - start);
globalThis.Date = class extends RealDate {
	constructor(...args) {
		super(...(args.length ? args : [now()]));
	}
	static now() {
		return now();
	}
};
