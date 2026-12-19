import { redirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { building } from '$app/env';
import { userFromSession } from '#lib/server/auth.js';
import { startJobs } from '#lib/server/jobs.js';
import { timeOutsideCalls, withTiming } from '#lib/server/timing.js';

if (!building) {
	timeOutsideCalls();
	startJobs();
}

// /mcp signs in with an access key of its own instead of the session cookie. /share/ pages are Reports their
// owners published for anyone with the link, and /img/ serves their covers (unguessable upload names).
const PUBLIC = ['/login', '/auth/', '/mcp', '/share/', '/img/'];

export const handle: Handle = ({ event, resolve }) => withTiming(event.url.pathname + event.url.search, async () => {
	event.locals.user = userFromSession(event.cookies.get('session'));
	const path = event.url.pathname;
	if (!event.locals.user && !PUBLIC.some((p) => path === p || path.startsWith(p))) {
		if (path.startsWith('/api/')) return new Response('Not signed in', { status: 401 });
		redirect(303, '/login');
	}
	return resolve(event);
});
