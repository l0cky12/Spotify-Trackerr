import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { all, get, run, setting, setSetting } from '#lib/server/db.js';
import { apiTokensOf, checkPassword, createApiToken, createUser, endSession, hashPassword, revokeApiToken, validUsername } from '#lib/server/auth.js';
import {
	activeSpotifyLink,
	checkGoogleApp,
	checkLastfmApp,
	connectionStatus,
	googleApp,
	googleLoginEnabled,
	LINKED_SQL,
	lastfmApp,
	lastfmLoginEnabled,
	listenbrainzLoginEnabled,
	savedGoogleClientId,
	savedLastfmKey,
	setGoogleServerApp,
	setLastfmServerApp,
	setLastfmUser,
	setListenbrainzUser,
	setOwnApp,
	setScrobbleSource,
	spotifyServerAppConfigured,
	stopYouTubePull,
	unlinkGoogle,
	unlinkSpotify
} from '#lib/server/connections.js';
import type { ScrobbleSource } from '#lib/server/connections.js';
import { syncUser } from '#lib/server/spotify.js';
import { retryGenresWithLastfm } from '#lib/server/enrich.js';
import { importEntries, readUploads } from '#lib/server/ingest.js';
import { storeUpload } from '#lib/server/entity.js';
import { top } from '#lib/server/stats.js';
import { bansOf, unban, BAN_KINDS, type BanKind } from '#lib/server/bans.js';
import { TIME_UNIT_CHOICES, type TimeUnit } from '#lib/time.js';

export const load: PageServerLoad = ({ locals, url }) => {
	const u = locals.user!;
	return {
		u: {
			username: u.username as string | null,
			displayName: u.display_name as string,
			hasPassword: !!u.password_hash,
			timezone: u.timezone as string,
			rankBy: u.rank_by as string,
			timeUnit: u.time_unit as string,
			public: !!u.public,
			avatar: (u.avatar as string | null) ?? null,
			syncMinutes: u.sync_minutes as number,
			...connectionStatus(u)
		},
		// Pictures to pick a profile picture from: the person's most played artists that have one.
		artistPictures: top('artist', { ids: [u.id], since: 0, until: Math.floor(Date.now() / 1000) + 1, rankBy: 'plays', tz: u.timezone }, 24)
			.filter((a) => a.image)
			.slice(0, 12)
			.map((a) => ({ id: a.id, name: a.name, image: a.image as string })),
		serverApp: spotifyServerAppConfigured(),
		lastfmLogin: lastfmLoginEnabled(),
		listenbrainzLogin: listenbrainzLoginEnabled(),
		listenbrainzCallback: `${url.origin}/auth/listenbrainz/callback`,
		googleLogin: googleLoginEnabled(),
		googleCallback: `${url.origin}/auth/google/callback`,
		callback: `${url.origin}/auth/spotify/callback`,
		mcpUrl: `${url.origin}/mcp`,
		apiTokens: apiTokensOf(u.id),
		imports: all('SELECT * FROM imports WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', u.id),
		bans: bansOf(u.id),
		pending: get('SELECT COUNT(*) n FROM tracks WHERE enriched != 1')!.n as number,
		syncChoices: SYNC_MINUTES,
		timezones: Intl.supportedValuesOf('timeZone'),
		error: url.searchParams.get('error'),
		linkedNow: url.searchParams.has('linked'),
		welcome: url.searchParams.has('welcome'),
		admin: u.is_admin
			? {
					allowSignup: setting('allow_signup') === '1',
					lastfmFromEnv: !!lastfmApp()?.fromEnv,
					lastfmKey: savedLastfmKey(),
					googleFromEnv: !!googleApp()?.fromEnv,
					googleClientId: savedGoogleClientId(),
					users: all(`SELECT id, username, display_name, is_admin, ${LINKED_SQL} linked, (SELECT COUNT(*) FROM plays WHERE user_id = users.id) plays FROM users ORDER BY id`)
				}
			: null
	};
};

const SYNC_MINUTES = [5, 10, 15, 20, 25, 30];

const requireAdmin = (locals: App.Locals) => {
	if (!locals.user?.is_admin) throw redirect(303, '/settings');
};

export const actions = {
	prefs: async ({ request, locals }) => {
		const f = await request.formData();
		const tz = String(f.get('timezone'));
		if (!Intl.supportedValuesOf('timeZone').includes(tz) && tz !== 'UTC') return fail(400, { section: 'prefs', error: 'Pick a time zone from the list.' });
		const name = String(f.get('display_name') ?? '').trim().slice(0, 60) || locals.user!.display_name;
		const unit = String(f.get('time_unit')) as TimeUnit;
		const timeUnit = TIME_UNIT_CHOICES.includes(unit) ? unit : 'auto';
		const theme = f.get('theme') ?? locals.user!.theme;
		if (theme !== 'dark' && theme !== 'light' && theme !== 'system') return fail(400, { section: 'prefs', error: 'Choose Dark, Light or System.' });
		run('UPDATE users SET display_name = ?, timezone = ?, rank_by = ?, time_unit = ?, theme = ?, public = ? WHERE id = ?', name, tz, f.get('rank_by') === 'minutes' ? 'minutes' : 'plays', timeUnit, theme, f.get('public') ? 1 : 0, locals.user!.id);
		locals.user!.theme = theme;
		return { section: 'prefs', saved: true };
	},
	/** Sets the profile picture from an upload or one of the person's top-artist pictures; neither clears it. */
	avatar: async ({ request, locals }) => {
		const f = await request.formData();
		const file = f.get('file');
		const pick = String(f.get('pick') ?? '').trim();
		let value: string | null = null;
		if (file instanceof File && file.size > 0) {
			const stored = await storeUpload(file);
			if ('error' in stored) return fail(400, { section: 'prefs', error: stored.error });
			value = stored.path;
		} else if (pick) {
			// Only pictures of artists this person actually played; anything else is a forged form.
			if (!get('SELECT 1 FROM artists a WHERE (a.image = ? OR a.image_override = ?) AND EXISTS (SELECT 1 FROM plays p WHERE p.user_id = ? AND p.artist_id = a.id)', pick, pick, locals.user!.id))
				return fail(400, { section: 'prefs', error: 'Pick one of the pictures shown.' });
			value = pick;
		}
		run('UPDATE users SET avatar = ? WHERE id = ?', value, locals.user!.id);
		return { section: 'prefs', saved: true };
	},
	/** A new MCP access key, shown once in the result. */
	createKey: async ({ request, locals }) => {
		const name = String((await request.formData()).get('name') ?? '');
		return { section: 'mcp', token: createApiToken(locals.user!.id, name) };
	},
	revokeKey: async ({ request, locals }) => {
		revokeApiToken(locals.user!.id, Number((await request.formData()).get('id')));
		return { section: 'mcp', saved: true };
	},
	unban: async ({ request, locals }) => {
		const f = await request.formData();
		const kind = String(f.get('kind')) as BanKind;
		if (!BAN_KINDS.includes(kind)) return fail(400, { section: 'bans', error: 'Nothing to unban.' });
		unban(locals.user!.id, kind, Number(f.get('id')));
		return { section: 'bans', saved: true };
	},
	password: async ({ request, locals }) => {
		const f = await request.formData();
		const u = locals.user!;
		const username = String(f.get('username') ?? u.username ?? '').trim();
		const pw = String(f.get('password') ?? '');
		if (u.password_hash && !checkPassword(String(f.get('current') ?? ''), u.password_hash)) return fail(400, { section: 'password', error: 'Your current password is wrong.' });
		if (!validUsername(username)) return fail(400, { section: 'password', error: 'Usernames are 3–32 letters, numbers, dots, dashes or underscores.' });
		if (pw.length < 8) return fail(400, { section: 'password', error: 'Use a password of at least 8 characters.' });
		if (get('SELECT 1 FROM users WHERE username = ? AND id != ?', username, u.id)) return fail(400, { section: 'password', error: 'That username is taken.' });
		run('UPDATE users SET username = ?, password_hash = ? WHERE id = ?', username, hashPassword(pw), u.id);
		return { section: 'password', saved: true };
	},
	syncEvery: async ({ request, locals }) => {
		const minutes = Number((await request.formData()).get('minutes'));
		if (!SYNC_MINUTES.includes(minutes)) return fail(400, { section: 'spotify', error: 'Pick how often to sync from the list.' });
		run('UPDATE users SET sync_minutes = ? WHERE id = ?', minutes, locals.user!.id);
		return { section: 'spotify', saved: true };
	},
	syncNow: async ({ locals }) => {
		const user = activeSpotifyLink(locals.user!.id);
		if (!user) return fail(400, { section: 'spotify', error: 'Link Spotify first.' });
		const r = await syncUser(user);
		if ('error' in r) return fail(502, { section: 'spotify', error: `Sync failed: ${r.error}` });
		return { section: 'spotify', synced: r.added };
	},
	unlink: async ({ locals }) => {
		if (!locals.user!.password_hash && !locals.user!.google_id)
			return fail(400, { section: 'spotify', error: 'Set a username and password or link Google first; otherwise you could no longer log in.' });
		unlinkSpotify(locals.user!.id);
		return { section: 'spotify', saved: true };
	},
	ownApp: async ({ request, locals }) => {
		const f = await request.formData();
		const id = String(f.get('client_id') ?? '').trim();
		const secret = String(f.get('client_secret') ?? '').trim();
		if (f.get('clear')) {
			setOwnApp(locals.user!.id, null);
			return { section: 'ownApp', saved: true };
		}
		if (!/^[a-f0-9]{32}$/i.test(id) || !/^[a-f0-9]{32}$/i.test(secret)) return fail(400, { section: 'ownApp', error: 'Client ID and secret are both 32-character codes from the Spotify dashboard.' });
		setOwnApp(locals.user!.id, { id, secret });
		return { section: 'ownApp', saved: true };
	},
	googleUnlink: async ({ locals }) => {
		if (!locals.user!.password_hash && !locals.user!.spotify_id)
			return fail(400, { section: 'google', error: 'Set a username and password or link Spotify first; otherwise you could no longer log in.' });
		unlinkGoogle(locals.user!.id);
		return { section: 'google', saved: true };
	},
	lastfmUnlink: async ({ locals }) => {
		setLastfmUser(locals.user!.id, null);
		return { section: 'lastfm', saved: true };
	},
	scrobbleSource: async ({ request, locals }) => {
		const source = String((await request.formData()).get('source') ?? '') || null;
		const u = connectionStatus(locals.user!);
		const linked: Record<string, boolean> = { lastfm: !!u.lastfmUser, listenbrainz: !!u.listenbrainzUser };
		if (source && !linked[source]) return fail(400, { section: 'youtube', error: 'Link that account first, under Last.fm or ListenBrainz.' });
		setScrobbleSource(locals.user!.id, source as ScrobbleSource | null);
		return { section: 'youtube', saved: true };
	},
	youtubeStop: async ({ locals }) => {
		await stopYouTubePull(locals.user!.id);
		return { section: 'youtube' };
	},
	listenbrainzUnlink: async ({ locals }) => {
		setListenbrainzUser(locals.user!.id, null);
		return { section: 'listenbrainz', saved: true };
	},
	lastfmApp: async ({ request, locals }) => {
		requireAdmin(locals);
		if (lastfmApp()?.fromEnv) return fail(400, { section: 'lastfm', error: "This server's Last.fm app is set in its .env file; change it there." });
		const f = await request.formData();
		const key = String(f.get('api_key') ?? '').trim();
		const secret = String(f.get('shared_secret') ?? '').trim();
		if (!/^[a-f0-9]{32}$/i.test(key) || !/^[a-f0-9]{32}$/i.test(secret)) return fail(400, { section: 'lastfm', error: 'The API key and shared secret are both 32-character codes from your Last.fm API account page.' });
		const check = await checkLastfmApp(key, secret);
		if (check === 'rejected') return fail(400, { section: 'lastfm', error: "Last.fm didn't accept that API key and shared secret. Copy both again from the same app." });
		if (check === 'unreachable') return fail(502, { section: 'lastfm', error: "Couldn't reach Last.fm to check the key. Try again in a minute." });
		setLastfmServerApp(key, secret);
		retryGenresWithLastfm();
		return { section: 'lastfm', saved: true };
	},
	googleApp: async ({ request, locals, url }) => {
		requireAdmin(locals);
		if (googleApp()?.fromEnv) return fail(400, { section: 'google', error: "This server's Google client is set in its .env file; change it there." });
		const f = await request.formData();
		const id = String(f.get('client_id') ?? '').trim();
		const secret = String(f.get('client_secret') ?? '').trim();
		if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id) || !secret)
			return fail(400, { section: 'google', error: 'Paste the client ID (it ends in .apps.googleusercontent.com) and the client secret from your OAuth client in the Google Cloud console.' });
		const check = await checkGoogleApp(id, secret, `${url.origin}/auth/google/callback`);
		if (check === 'rejected') return fail(400, { section: 'google', error: "Google didn't accept that client ID and secret. Copy both again from the same OAuth client." });
		if (check === 'unreachable') return fail(502, { section: 'google', error: "Couldn't reach Google to check the client. Try again in a minute." });
		setGoogleServerApp(id, secret);
		return { section: 'google', saved: true };
	},
	import: async ({ request, locals }) => {
		const files = (await request.formData()).getAll('files').filter((f): f is File => f instanceof File && f.size > 0);
		if (!files.length) return fail(400, { section: 'import', error: 'Choose at least one file.' });
		try {
			const parsed = readUploads(await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))));
			return { section: 'import', summary: importEntries(locals.user!.id, parsed) };
		} catch (e) {
			return fail(400, { section: 'import', error: (e as Error).message });
		}
	},
	deleteAccount: async ({ request, locals, cookies }) => {
		const u = locals.user!;
		if (String((await request.formData()).get('confirm')) !== 'DELETE') return fail(400, { section: 'account', error: 'Type DELETE to confirm.' });
		const otherAdmins = get('SELECT COUNT(*) n FROM users WHERE is_admin = 1 AND id != ?', u.id)!.n;
		const others = get('SELECT COUNT(*) n FROM users WHERE id != ?', u.id)!.n;
		if (u.is_admin && !otherAdmins && others) return fail(400, { section: 'account', error: 'Make someone else an admin before deleting the only admin account.' });
		endSession(cookies);
		run('DELETE FROM users WHERE id = ?', u.id);
		redirect(303, '/login');
	},
	adminSignup: async ({ request, locals }) => {
		requireAdmin(locals);
		setSetting('allow_signup', (await request.formData()).get('allow') ? '1' : '0');
		return { section: 'admin', saved: true };
	},
	adminCreate: async ({ request, locals }) => {
		requireAdmin(locals);
		const f = await request.formData();
		const username = String(f.get('username') ?? '').trim();
		const pw = String(f.get('password') ?? '');
		if (!validUsername(username)) return fail(400, { section: 'admin', error: 'Usernames are 3–32 letters, numbers, dots, dashes or underscores.' });
		if (pw.length < 8) return fail(400, { section: 'admin', error: 'Use a password of at least 8 characters.' });
		if (get('SELECT 1 FROM users WHERE username = ?', username)) return fail(400, { section: 'admin', error: 'That username is taken.' });
		createUser({ username, password: pw, display_name: username, timezone: locals.user!.timezone });
		return { section: 'admin', saved: true };
	},
	adminToggle: async ({ request, locals }) => {
		requireAdmin(locals);
		const id = Number((await request.formData()).get('id'));
		if (id === locals.user!.id) return fail(400, { section: 'admin', error: "You can't remove your own admin access." });
		run('UPDATE users SET is_admin = 1 - is_admin WHERE id = ?', id);
		return { section: 'admin', saved: true };
	},
	adminDelete: async ({ request, locals }) => {
		requireAdmin(locals);
		const id = Number((await request.formData()).get('id'));
		if (id === locals.user!.id) return fail(400, { section: 'admin', error: 'Delete your own account from the Account section instead.' });
		run('DELETE FROM users WHERE id = ?', id);
		return { section: 'admin', saved: true };
	}
} satisfies Actions;
