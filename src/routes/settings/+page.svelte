<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { formatWhen, formatDate, TIME_UNIT_CHOICES } from '#lib/time.js';
	import { fmt } from '#lib/nav.js';
	import Cover from '#lib/components/Cover.svelte';

	let { data, form } = $props();
	let importing = $state(false);
	let syncing = $state(false);
	const msg = (section: string) => (form?.section === section ? form : null);
	const browserTz = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';

	// One section shows at a time, picked by ?section= so it renders on the server and works without JavaScript.
	// Each form posts to ?section=<id>&/<action> so the same section reopens with its result.
	const sections = $derived([
		{ id: 'spotify', group: 'Connections', title: 'Spotify', alert: (!data.u.linked && !data.u.scrobbleSource) || data.u.needsReconnect || !!data.u.lastError, body: spotifySection },
		...(data.googleLogin || data.u.googleLinked || data.admin ? [{ id: 'google', group: 'Connections', title: 'Google', alert: false, body: googleSection }] : []),
		{ id: 'lastfm', group: 'Connections', title: 'Last.fm', alert: false, body: lastfmSection },
		{ id: 'listenbrainz', group: 'Connections', title: 'ListenBrainz', alert: false, body: listenbrainzSection },
		{ id: 'youtube', group: 'Connections', title: 'YouTube Music', alert: !!data.u.scrobbleError || (data.u.youtubePull && !!data.u.youtubeError), body: youtubeSection },
		{ id: 'ownApp', group: 'Connections', title: 'Your own Spotify app', alert: false, body: ownAppSection },
		{ id: 'mcp', group: 'Connections', title: 'AI assistant', alert: false, body: mcpSection },
		{ id: 'import', group: 'Your data', title: 'Import your history', alert: false, body: importSection },
		{ id: 'bans', group: 'Your data', title: 'Banned', alert: false, body: bansSection },
		{ id: 'prefs', group: 'Profile', title: 'Preferences', alert: false, body: prefsSection },
		{ id: 'password', group: 'Profile', title: data.u.hasPassword ? 'Username and password' : 'Add a username and password', alert: false, body: passwordSection },
		{ id: 'account', group: 'Profile', title: 'Account', alert: false, body: accountSection },
		...(data.admin ? [{ id: 'admin', group: 'Server', title: 'Admin', alert: false, body: adminSection }] : [])
	]);
	const groups = $derived([...new Set(sections.map((s) => s.group))]);
	const current = $derived(sections.find((s) => s.id === (page.url.searchParams.get('section') ?? (data.welcome ? 'import' : 'spotify'))) ?? sections[0]);
</script>

<h1>Settings</h1>

{#if data.welcome}<p class="ok">Welcome! Your account is ready. Import your Spotify or YouTube Music history to fill in the past.</p>{/if}
{#if data.error}<p class="error">{data.error}</p>{/if}

<div class="layout">
	<nav aria-label="Settings sections">
		{#each groups as g (g)}
			<p class="group">{g}</p>
			{#each sections.filter((s) => s.group === g) as s (s.id)}
				<a href="?section={s.id}" aria-current={s.id === current.id ? 'true' : undefined}>
					{s.title}
					{#if s.alert}<span class="dot" aria-hidden="true"></span><span class="sr-only">(needs attention)</span>{/if}
				</a>
			{/each}
		{/each}
	</nav>
	<section class="panel" class:wide={current.id === 'admin'}>
		<h2>{current.title}</h2>
		{@render current.body()}
	</section>
</div>

{#snippet spotifySection()}
{#if data.u.needsReconnect}
	<p><span class="error">Sync stopped: this Spotify link can't be used any more.</span> Sign in again to keep syncing.</p>
	<a class="button" href="/auth/spotify?mode=link">Reconnect Spotify</a>
{:else if data.u.linked}
	<p>
		{#if data.u.lastError}
			<span class="error">Last sync failed: {data.u.lastError}</span>
		{:else}
			<span class="ok">Linked.</span> New plays sync every {data.u.syncMinutes} minutes{#if data.u.lastSync}; last checked {formatWhen(data.u.lastSync, data.u.timezone)}{/if}.
		{/if}
	</p>
	<div class="row sync">
		<form method="POST" action="?section=spotify&/syncEvery" use:enhance class="row">
			<label>Sync every
				<select name="minutes" value={data.u.syncMinutes}>
					{#each data.syncChoices as m (m)}<option value={m}>{m} minutes</option>{/each}
				</select>
			</label>
			<button class="secondary">Save</button>
		</form>
		<form
			method="POST"
			action="?section=spotify&/syncNow"
			use:enhance={() => {
				syncing = true;
				return async ({ update }) => {
					await update();
					syncing = false;
				};
			}}
		>
			<button disabled={syncing}>{syncing ? 'Syncing…' : 'Sync now'}</button>
		</form>
	</div>
	{#if msg('spotify')?.synced !== undefined}<p class="ok">Synced: {msg('spotify')?.synced === 1 ? '1 new play' : `${fmt(msg('spotify')?.synced ?? 0)} new plays`}.</p>{/if}
	{#if msg('spotify')?.saved}<p class="ok">Saved.</p>{/if}
	{#if data.u.expiresAt}<p class="muted">Spotify ends this link on {formatDate(data.u.expiresAt, data.u.timezone)}, six months after you signed in. Reconnect any time to reset it.</p>{/if}
	<div class="row">
		<a class="button" href="/auth/spotify?mode=link">Reconnect Spotify</a>
		<form method="POST" action="?section=spotify&/unlink" use:enhance><button class="secondary">Unlink Spotify</button></form>
	</div>
	<p class="muted small">Unlinking stops syncing. Your history stays.</p>
{:else if data.serverApp || data.u.ownClientId}
	<p>Sign in with Spotify to track new plays automatically. Past plays come from <a href="?section=import">your history file</a>.</p>
	<a class="button" href="/auth/spotify?mode=link">Sign in with Spotify</a>
{:else}
	<p class="muted">No Spotify app is set up on this server yet. <a href="?section=ownApp">Add your own</a>, or ask the admin to set one up.</p>
{/if}
{#if msg('spotify')?.error}<p class="error">{msg('spotify')?.error}</p>{/if}
{/snippet}

{#snippet importSection()}
<p>
	<strong>Spotify:</strong> request <strong>Extended streaming history</strong> on Spotify's
	<a href="https://www.spotify.com/account/privacy/" target="_blank" rel="noopener">privacy page</a>. It can take up to 30 days to arrive. Upload the .zip, or the
	<code>Streaming_History_Audio_*.json</code> files inside it.
</p>
<p>
	<strong>YouTube Music:</strong> on <a href="https://takeout.google.com/" target="_blank" rel="noopener">Google Takeout</a>, choose only
	<strong>YouTube and YouTube Music</strong>, set it to include just history, and under <strong>Multiple formats</strong> pick JSON for history. Upload the .zip, or the
	<code>watch-history.json</code> inside it. Takeout doesn't say how long you listened, so each song counts as its full length once its length is known.
</p>
<p>Importing again is safe: plays already here are skipped.</p>
<form
	method="POST"
	action="?section=import&/import"
	enctype="multipart/form-data"
	use:enhance={() => {
		importing = true;
		return async ({ update }) => {
			await update();
			importing = false;
		};
	}}
>
	<input type="file" name="files" accept=".json,.zip,application/json,application/zip" multiple required />
	<button disabled={importing}>{importing ? 'Importing…' : 'Import'}</button>
</form>
{#if msg('import')?.error}<p class="error">{msg('import')?.error}</p>{/if}
{#if msg('import')?.summary}
	{@const s = msg('import')!.summary!}
	<p class="ok">Added {fmt(s.added)} plays.</p>
	<p class="muted small">
		Skipped {fmt(s.duplicates)} already here, {fmt(s.skipped_short)} played under 30 seconds, {fmt(s.skipped_private)} from private sessions, {fmt(s.skipped_other)} podcasts, audiobooks or videos.
	</p>
{/if}
{#if data.pending}<p class="muted small">Looking up artwork and genres for {fmt(data.pending)} songs in the background.</p>{/if}
{#if data.imports.length}
	<table>
		<thead><tr><th>When</th><th>Added</th><th>Already here</th><th>Under 30 s</th><th>Private</th><th>Other</th></tr></thead>
		<tbody>
			{#each data.imports as i (i.id)}
				<tr title={i.files}>
					<td>{formatWhen(i.created_at, data.u.timezone)}</td>
					<td>{fmt(i.added)}</td>
					<td>{fmt(i.duplicates)}</td>
					<td>{fmt(i.skipped_short)}</td>
					<td>{fmt(i.skipped_private)}</td>
					<td>{fmt(i.skipped_other)}</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}
{/snippet}

{#snippet bansSection()}
<p>
	Songs, albums and artists you banned don't show up anywhere in the app, and their plays are left out of your stats. The plays aren't deleted:
	unban something and it comes back everywhere. To ban something, open its page and choose <strong>Ban</strong>.
</p>
{#if msg('bans')?.error}<p class="error">{msg('bans')?.error}</p>{/if}
{#if data.bans.length}
	<ul class="bans">
		{#each data.bans as b (b.kind + b.id)}
			<li>
				<Cover src={b.image} alt={b.name} size={44} round={b.kind === 'artist'} />
				<div class="ban-name">
					<a href="/{b.kind}/{b.id}">{b.name}</a>
					<small class="muted">{{ track: 'Song', album: 'Album', artist: 'Artist' }[b.kind]}{b.artist ? ` by ${b.artist}` : ''} · banned {formatDate(b.created_at, data.u.timezone)}</small>
				</div>
				<form method="POST" action="?section=bans&/unban" use:enhance>
					<input type="hidden" name="kind" value={b.kind} />
					<input type="hidden" name="id" value={b.id} />
					<button class="secondary small-btn">Unban</button>
				</form>
			</li>
		{/each}
	</ul>
{:else}
	<p class="muted">Nothing banned yet.</p>
{/if}
{/snippet}

{#snippet prefsSection()}
<form method="POST" action="?section=prefs&/prefs" use:enhance={() => ({ update }) => update({ reset: false })} class="stack">
	<fieldset class="appearance">
		<legend>Appearance</legend>
		{#each ['Dark', 'Light', 'System'] as mode (mode)}
			<label class="inline">
				<input type="radio" name="theme" value={mode.toLowerCase()} checked={data.me?.theme === mode.toLowerCase()} />
				{mode}
			</label>
		{/each}
	</fieldset>
	<label>Display name <input name="display_name" value={data.u.displayName} maxlength="60" /></label>
	<label>
		Time zone
		<select name="timezone" value={data.u.timezone}>
			{#each data.timezones as tz (tz)}<option value={tz}>{tz}</option>{/each}
			{#if !data.timezones.includes('UTC')}<option value="UTC">UTC</option>{/if}
		</select>
		{#if browserTz !== data.u.timezone}<small class="muted">Your browser is set to {browserTz}.</small>{/if}
	</label>
	<fieldset>
		<legend>Rank top songs, albums and artists by</legend>
		<label class="inline"><input type="radio" name="rank_by" value="plays" checked={data.u.rankBy === 'plays'} /> Number of plays</label>
		<label class="inline"><input type="radio" name="rank_by" value="minutes" checked={data.u.rankBy === 'minutes'} /> Time listened</label>
	</fieldset>
	<label>
		Show time listened in
		<select name="time_unit" value={data.u.timeUnit}>
			{#each TIME_UNIT_CHOICES as unit (unit)}<option value={unit}>{unit === 'auto' ? 'Auto (bigger units as the time grows)' : unit[0].toUpperCase() + unit.slice(1)}</option>{/each}
		</select>
	</label>
	<label class="inline"><input type="checkbox" name="public" checked={data.u.public} /> Let other people on this server see my listening</label>
	<button>Save preferences</button>
	{#if msg('prefs')?.saved}<p class="ok">Saved.</p>{/if}
	{#if msg('prefs')?.error}<p class="error">{msg('prefs')?.error}</p>{/if}
</form>

<h3 class="sub">Profile picture</h3>
<p class="muted small">Shown next to your name on the People page. Upload a picture, or pick one of your top artists' pictures.</p>
<form method="POST" action="?section=prefs&/avatar" enctype="multipart/form-data" class="stack avatar">
	<div class="row">
		<Cover src={data.u.avatar} alt={data.u.displayName} size={72} round />
		<label>Upload a picture <input name="file" type="file" accept="image/*" /></label>
	</div>
	{#if data.artistPictures.length}
		<fieldset>
			<legend>Or pick an artist's picture</legend>
			<div class="picks">
				<label class="pick" title="No picture"><input type="radio" name="pick" value="" checked={!data.u.avatar} /><span class="none">None</span></label>
				{#each data.artistPictures as a (a.id)}
					<label class="pick" title={a.name}><input type="radio" name="pick" value={a.image} checked={data.u.avatar === a.image} /><Cover src={a.image} alt={a.name} size={56} round /></label>
				{/each}
			</div>
		</fieldset>
	{/if}
	<div><button>Save picture</button></div>
</form>
{/snippet}

{#snippet passwordSection()}
{#if !data.u.hasPassword}<p class="muted">Lets you log in without Spotify or Google.</p>{/if}
<form method="POST" action="?section=password&/password" use:enhance class="stack">
	<label>Username <input name="username" value={data.u.username ?? ''} autocomplete="username" required /></label>
	{#if data.u.hasPassword}<label>Current password <input name="current" type="password" autocomplete="current-password" required /></label>{/if}
	<label>New password <input name="password" type="password" autocomplete="new-password" minlength="8" required /></label>
	<button>Save password</button>
	{#if msg('password')?.saved}<p class="ok">Saved.</p>{/if}
	{#if msg('password')?.error}<p class="error">{msg('password')?.error}</p>{/if}
</form>
{/snippet}

{#snippet ownAppSection()}
<p class="muted">
	Spotify lets each app link only 5 accounts. If this server's app is full, create your own free app at
	<a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">developer.spotify.com/dashboard</a> (the app's owner needs Premium), add this
	redirect address, then paste its Client ID and secret here and sign in with Spotify again.
</p>
<p><code>{data.callback}</code></p>
<form method="POST" action="?section=ownApp&/ownApp" use:enhance class="stack">
	<label>Client ID <input name="client_id" value={data.u.ownClientId ?? ''} autocomplete="off" /></label>
	<label>Client secret <input name="client_secret" type="password" placeholder={data.u.ownClientId ? 'Saved' : ''} autocomplete="off" /></label>
	<div class="row">
		<button>Save my app</button>
		{#if data.u.ownClientId}<button class="secondary" name="clear" value="1">Stop using my app</button>{/if}
	</div>
	{#if msg('ownApp')?.saved}<p class="ok">Saved. Sign in with Spotify again to link through it.</p>{/if}
	{#if msg('ownApp')?.error}<p class="error">{msg('ownApp')?.error}</p>{/if}
</form>
{/snippet}

{#snippet lastfmSection()}
{#if data.u.lastfmUser}
	<p>
		<span class="ok">Linked</span> as
		<a href="https://www.last.fm/user/{encodeURIComponent(data.u.lastfmUser)}" target="_blank" rel="noopener">{data.u.lastfmUser}</a>.
		<a href="/discover">Discover</a> picks new music from your Last.fm top artists and songs of the last month.
	</p>
	<div class="row">
		{#if data.lastfmLogin}<a class="button" href="/auth/lastfm">Reconnect Last.fm</a>{/if}
		<form method="POST" action="?section=lastfm&/lastfmUnlink" use:enhance><button class="secondary">Unlink Last.fm</button></form>
	</div>
	<p class="muted small">Unlinking makes Discover go back to what you've played here.</p>
{:else if data.lastfmLogin}
	<p>Sign in with Last.fm so <a href="/discover">Discover</a> picks new music from everything you scrobble, not just what you've played here.</p>
	<a class="button" href="/auth/lastfm">Sign in with Last.fm</a>
{:else if !data.admin}
	<p class="muted">Last.fm sign-in isn't turned on for this server yet. Ask the admin to turn it on.</p>
{:else if data.admin.lastfmFromEnv}
	<p class="muted">This server's Last.fm key is set in its <code>.env</code> file. Add <code>LASTFM_SHARED_SECRET</code> from the same Last.fm app there to turn on sign-in.</p>
{/if}
{#if data.admin && !data.admin.lastfmFromEnv}
	{#if data.lastfmLogin}
		<details>
			<summary class="muted small">Change this server's Last.fm app</summary>
			{@render lastfmAppForm()}
		</details>
	{:else}
		<p>
			Turn on Last.fm sign-in for everyone on this server. Create a free app at
			<a href="https://www.last.fm/api/account/create" target="_blank" rel="noopener">last.fm/api/account/create</a> (any name; leave the callback URL empty), then paste
			its API key and shared secret here.
		</p>
		{@render lastfmAppForm()}
	{/if}
{/if}
{#if msg('lastfm')?.error}<p class="error">{msg('lastfm')?.error}</p>{/if}
{/snippet}

{#snippet lastfmAppForm()}
<form method="POST" action="?section=lastfm&/lastfmApp" use:enhance class="stack">
	<label>API key <input name="api_key" value={data.admin?.lastfmKey} autocomplete="off" required /></label>
	<label>Shared secret <input name="shared_secret" type="password" placeholder={data.admin?.lastfmKey ? 'Saved' : ''} autocomplete="off" required /></label>
	<button>Save and turn on</button>
	<p class="muted small">The secret is stored encrypted.</p>
</form>
{/snippet}

{#snippet listenbrainzSection()}
{#if data.u.listenbrainzUser}
	<p>
		<span class="ok">Connected</span> as
		<a href="https://listenbrainz.org/user/{encodeURIComponent(data.u.listenbrainzUser)}/" target="_blank" rel="noopener">{data.u.listenbrainzUser}</a>.
		{#if data.u.lastfmUser}<a href="/discover">Discover</a> uses Last.fm first, and ListenBrainz when Last.fm has nothing for the last month.{:else}<a href="/discover">Discover</a> picks new music from your ListenBrainz top artists and songs of the last month.{/if}
	</p>
	<form method="POST" action="?section=listenbrainz&/listenbrainzUnlink" use:enhance><button class="secondary">Unlink ListenBrainz</button></form>
{:else if data.listenbrainzLogin}
	<p>Sign in with ListenBrainz (your MusicBrainz account) so <a href="/discover">Discover</a> picks new music from everything you listen to, not just what you've played here.</p>
	<a class="button" href="/auth/listenbrainz">Sign in with ListenBrainz</a>
{:else}
	<p class="muted">
		ListenBrainz sign-in isn't set up on this server yet.
		{#if data.admin}
			Register an app at <a href="https://musicbrainz.org/account/applications/register" target="_blank" rel="noopener">musicbrainz.org/account/applications</a>
			(type: web application) with this callback URL, then add its <code>MUSICBRAINZ_CLIENT_ID</code> and <code>MUSICBRAINZ_CLIENT_SECRET</code> to the server's <code>.env</code>.
		{:else}
			Ask the admin to set it up.
		{/if}
	</p>
	{#if data.admin}<p><code>{data.listenbrainzCallback}</code></p>{/if}
{/if}
{/snippet}

{#snippet googleSection()}
{#if data.u.googleLinked}
	<p><span class="ok">Linked</span>{#if data.u.googleEmail} as {data.u.googleEmail}{/if}. You can log in with Google.</p>
	<form method="POST" action="?section=google&/googleUnlink" use:enhance><button class="secondary">Unlink Google</button></form>
	<p class="muted small">Logging in with Google reads none of your listening. To pull your YouTube Music plays from Google, see <a href="?section=youtube">YouTube Music</a>.</p>
{:else if data.googleLogin}
	<p>Link your Google account to log in with Google. It's only used to log you in, not to read your listening.</p>
	<a class="button" href="/auth/google?mode=link">Link Google</a>
{/if}
{#if data.admin && !data.admin.googleFromEnv}
	{#if data.googleLogin}
		<details>
			<summary class="muted small">Change this server's Google client</summary>
			{@render googleAppForm()}
		</details>
	{:else}
		<p>
			Turn on Google sign-in for everyone on this server. Create an OAuth client (type: web application) in the
			<a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Google Cloud console</a> with this redirect URI, then paste its
			client ID and client secret here. Everyone else just clicks <strong>Sign in with Google</strong>.
		</p>
		<p><code>{data.googleCallback}</code></p>
		{@render googleAppForm()}
	{/if}
{/if}
{#if msg('google')?.error}<p class="error">{msg('google')?.error}</p>{/if}
{/snippet}

{#snippet googleAppForm()}
<form method="POST" action="?section=google&/googleApp" use:enhance class="stack">
	<label>Client ID <input name="client_id" value={data.admin?.googleClientId} autocomplete="off" required /></label>
	<label>Client secret <input name="client_secret" type="password" placeholder={data.admin?.googleClientId ? 'Saved' : ''} autocomplete="off" required /></label>
	<button>Save and turn on</button>
	<p class="muted small">The secret is stored encrypted.</p>
</form>
{/snippet}

{#snippet youtubeSection()}
{#if data.googleLogin}
	<p>YouTube Music has no live feed of what you play. Google can send this server your YouTube history once a day, or you can bring it here yourself in two steps.</p>
	<h3 class="sub">Pull from Google every day</h3>
	{#if data.u.youtubePull}
		{#if data.u.youtubeJob}
			<p>Google is preparing your history. That can take a few minutes to a few hours.</p>
		{:else if data.u.youtubePulledAt}
			<p><span class="ok">Pulling.</span> Last pulled {formatWhen(data.u.youtubePulledAt, data.u.timezone)}. Plays from the last day come with the next pull.</p>
		{:else}
			<p>The first pull starts within a few minutes and brings in your whole YouTube Music history.</p>
		{/if}
		{#if data.u.youtubeError}<p class="error">Last try failed: {data.u.youtubeError}</p>{/if}
		<form method="POST" action="?section=youtube&/youtubeStop" use:enhance><button class="secondary">Stop pulling</button></form>
	{:else}
		{#if data.u.youtubeError}<p class="error">{data.u.youtubeError}</p>{/if}
		<p>
			Let this server read your YouTube history from Google once, and it pulls your YouTube Music plays every day. Other YouTube videos are skipped. On
			Google's screen, allow access for 30 or 180 days; access for one time pulls once.
		</p>
		<a class="button" href="/auth/google?mode=youtube">Connect YouTube history</a>
	{/if}
	{#if data.admin}
		<p class="muted small">
			Pulling needs the Data Portability API turned on in the same Google Cloud project as this server's Google client, and the
			<code>dataportability.myactivity.youtube</code> scope added to its OAuth consent screen. Google has to verify the app for that Restricted scope; until
			then only the test users listed on the consent screen can connect.
		</p>
	{/if}
{:else}
	<p>YouTube Music has no live feed of what you play, so your YouTube Music listening comes here in two steps.</p>
{/if}
<h3 class="sub">1. Your history so far</h3>
<p>
	Export it from Google Takeout and upload it under <a href="?section=import">Import your history</a>. In Takeout, choose JSON for history under
	<strong>Multiple formats</strong>; the HTML file can't be read.
</p>
<h3 class="sub">2. New plays</h3>
<p>
	Set up a scrobbler that sends what you play to Last.fm or ListenBrainz: <a href="https://web-scrobbler.com/" target="_blank" rel="noopener">Web Scrobbler</a>
	in your browser, or <a href="https://github.com/kawaiiDango/pano-scrobbler" target="_blank" rel="noopener">Pano Scrobbler</a> on your phone. Link that account under
	<a href="?section=lastfm">Last.fm</a> or <a href="?section=listenbrainz">ListenBrainz</a>, then pick it here.
</p>
<form method="POST" action="?section=youtube&/scrobbleSource" use:enhance={() => ({ update }) => update({ reset: false })} class="row">
	<label>
		Count scrobbles as plays
		<select name="source" value={data.u.scrobbleSource ?? ''}>
			<option value="">Off</option>
			<option value="lastfm" disabled={!data.u.lastfmUser}>Last.fm{data.u.lastfmUser ? ` (${data.u.lastfmUser})` : ' (not linked)'}</option>
			<option value="listenbrainz" disabled={!data.u.listenbrainzUser}>ListenBrainz{data.u.listenbrainzUser ? ` (${data.u.listenbrainzUser})` : ' (not linked)'}</option>
		</select>
	</label>
	<button class="secondary">Save</button>
</form>
{#if msg('youtube')?.error}<p class="error">{msg('youtube')?.error}</p>{/if}
{#if msg('youtube')?.saved}<p class="ok">Saved.</p>{/if}
{#if data.u.scrobbleSource}
	{#if data.u.scrobbleError}
		<p class="error">Last check failed: {data.u.scrobbleError}</p>
	{:else if data.u.scrobblesThrough}
		<p>
			<span class="ok">Counting.</span> New scrobbles are checked every {data.u.syncMinutes} minutes; the newest counted is from
			{formatWhen(data.u.scrobblesThrough, data.u.timezone)}.
		</p>
	{:else}
		<p>The first check brings in all your scrobbles, which can take a few minutes for a long history.</p>
	{/if}
	<p class="muted small">
		A scrobble of a song you also synced from Spotify or imported from Takeout around the same time counts once. Switching accounts keeps the plays already
		counted.
	</p>
{/if}
{/snippet}

{#snippet mcpSection()}
<p>
	Connect an AI assistant (Claude, or any app that supports MCP servers) so it can watch for concerts by the artists you
	<a href="/shows">watch</a>. It reads your watchlist and home, searches for shows near you, and saves new ones to Shows. It can also change your
	watchlist and home, and see your top artists. It can't see your listening history or change anything else.
</p>
<p>MCP server address:</p>
<p><code>{data.mcpUrl}</code></p>
{#if msg('mcp')?.token}
	{@const token = msg('mcp')!.token}
	<div class="key">
		<p class="ok">Your new access key. Copy it now; it won't be shown again.</p>
		<p><code>{token}</code></p>
		<p class="small">For <strong>Claude Code</strong>, run:</p>
		<p><code>claude mcp add --transport http trackerr {data.mcpUrl} --header "Authorization: Bearer {token}"</code></p>
		<p class="small">For apps with an MCP settings file:</p>
		<pre><code>{JSON.stringify({ mcpServers: { trackerr: { type: 'http', url: data.mcpUrl, headers: { Authorization: `Bearer ${token}` } } } }, null, 2)}</code></pre>
		<p class="small">For apps that only take an address, such as a claude.ai custom connector, use this one (keep it private; it has the key in it):</p>
		<p><code>{data.mcpUrl}?key={token}</code></p>
	</div>
{/if}
<form method="POST" action="?section=mcp&/createKey" use:enhance class="row">
	<label>Key name <input name="name" placeholder="Claude" maxlength="60" /></label>
	<button>Make an access key</button>
</form>
{#if data.apiTokens.length}
	<table>
		<thead><tr><th>Key</th><th>Made</th><th>Last used</th><th></th></tr></thead>
		<tbody>
			{#each data.apiTokens as t (t.id)}
				<tr>
					<td>{t.name}</td>
					<td>{formatDate(t.created_at, data.u.timezone)}</td>
					<td>{t.last_used_at ? formatWhen(t.last_used_at, data.u.timezone) : 'Never'}</td>
					<td>
						<form method="POST" action="?section=mcp&/revokeKey" use:enhance={({ cancel }) => { if (!confirm(`Revoke ${t.name}? Assistants using it will stop working.`)) cancel(); }}>
							<input type="hidden" name="id" value={t.id} />
							<button class="danger small-btn">Revoke</button>
						</form>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}
<h3 class="sub">Try asking</h3>
<p class="muted">“Check Trackerr for shows near me by the artists I watch. Save any you find and tell me which ones are new.”</p>
<p class="muted small">
	To be alerted without asking, run that on a schedule, for example a weekly scheduled task in your assistant. The assistant has to be able to reach
	this address: apps on your own devices can use your Tailscale address, but cloud apps like claude.ai need the public address.
</p>
{/snippet}

{#snippet accountSection()}
<form method="POST" action="/logout"><button class="secondary">Log out</button></form>
<form method="POST" action="?section=account&/deleteAccount" use:enhance class="stack danger-zone">
	<label>Delete my account and all my plays. Type DELETE to confirm. <input name="confirm" autocomplete="off" /></label>
	<button class="danger">Delete account</button>
	{#if msg('account')?.error}<p class="error">{msg('account')?.error}</p>{/if}
</form>
{/snippet}

{#snippet adminSection()}
{#if data.admin}
	<form method="POST" action="?section=admin&/adminSignup" use:enhance={() => ({ update }) => update({ reset: false })}>
		<label class="inline">
			<input type="checkbox" name="allow" checked={data.admin.allowSignup} onchange={(e) => e.currentTarget.form?.requestSubmit()} />
			Anyone can create an account with a username and password
		</label>
	</form>
	<p class="muted small">Spotify sign-in always creates an account, but only for Spotify accounts you've added to the app's user list in the Spotify dashboard (up to 5).</p>
	{#if data.googleLogin}<p class="muted small">Google sign-in creates an account only while the box above is ticked. Otherwise people link Google in Settings after logging in another way.</p>{/if}
	{#if data.serverApp}<p class="muted small">Register <code>{data.callback}</code> (and the same path on your other address) as a redirect URI in the server's Spotify app.</p>{/if}
	<table>
		<thead><tr><th>Name</th><th>Username</th><th>Spotify</th><th>Plays</th><th>Admin</th><th></th></tr></thead>
		<tbody>
			{#each data.admin.users as usr (usr.id)}
				<tr>
					<td>{usr.display_name}</td>
					<td>{usr.username ?? ''}</td>
					<td>{usr.linked ? 'Linked' : ''}</td>
					<td>{fmt(usr.plays)}</td>
					<td>
						<form method="POST" action="?section=admin&/adminToggle" use:enhance>
							<input type="hidden" name="id" value={usr.id} />
							<button class="secondary small-btn">{usr.is_admin ? 'Remove admin' : 'Make admin'}</button>
						</form>
					</td>
					<td>
						<form method="POST" action="?section=admin&/adminDelete" use:enhance={({ cancel }) => { if (!confirm(`Delete ${usr.display_name} and all their plays?`)) cancel(); }}>
							<input type="hidden" name="id" value={usr.id} />
							<button class="danger small-btn">Delete</button>
						</form>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
	<form method="POST" action="?section=admin&/adminCreate" use:enhance class="row create">
		<label>Username <input name="username" required /></label>
		<label>Password <input name="password" type="password" minlength="8" required autocomplete="new-password" /></label>
		<button>Create user</button>
	</form>
	{#if msg('admin')?.error}<p class="error">{msg('admin')?.error}</p>{/if}
{/if}
{/snippet}

<style>
	h1 {
		margin-bottom: 20px;
	}
	.panel p {
		margin: 0 0 10px;
		max-width: 70ch;
	}
	.row {
		display: flex;
		gap: 10px;
		align-items: end;
		flex-wrap: wrap;
	}
	.sync {
		margin-bottom: 14px;
	}
	.appearance {
		grid-template-columns: repeat(3, 1fr);
	}
	.appearance label {
		justify-content: center;
		padding: 10px 0;
		border-radius: 9px;
		background: var(--surface-2);
		cursor: pointer;
		gap: 4px;
	}
	.appearance input {
		margin: 0;
	}
	.appearance label:has(:checked) {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.stack {
		grid-template-columns: minmax(0, 1fr);
		display: grid;
		gap: 12px;
	}
	.inline {
		display: flex;
		gap: 8px;
		align-items: center;
	}
	fieldset {
		border: 0;
		padding: 0;
		margin: 0;
		display: grid;
		gap: 6px;
	}
	legend {
		font-size: 0.9rem;
		margin-bottom: 6px;
	}
	.small {
		font-size: 0.85rem;
	}
	.sub {
		margin: 24px 0 6px;
		font-size: 0.95rem;
	}
	.picks {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.pick {
		cursor: pointer;
		border-radius: 50%;
		padding: 3px;
		border: 2px solid transparent;
	}
	.pick input {
		position: absolute;
		opacity: 0;
		width: 0;
		height: 0;
	}
	.pick:has(input:checked) {
		border-color: var(--series-1);
	}
	.pick:has(input:focus-visible) {
		outline: 2px solid var(--series-1);
	}
	.pick .none {
		display: inline-grid;
		place-items: center;
		width: 56px;
		height: 56px;
		border-radius: 50%;
		background: var(--surface-2);
		font-size: 0.75rem;
		color: var(--muted);
	}
	code {
		background: var(--surface-2);
		padding: 2px 6px;
		border-radius: 4px;
		font-size: 0.85rem;
		word-break: break-all;
	}
	table {
		border-collapse: collapse;
		font-size: 0.85rem;
		margin: 12px 0;
		font-variant-numeric: tabular-nums;
		width: 100%;
	}
	th {
		text-align: left;
		color: var(--muted);
		font-weight: 400;
	}
	td,
	th {
		padding: 5px 10px 5px 0;
		border-bottom: 1px solid var(--grid);
	}
	.bans {
		list-style: none;
		padding: 0;
		margin: 12px 0 0;
		display: grid;
	}
	.bans li {
		display: flex;
		gap: 12px;
		align-items: center;
		padding: 8px 0;
		border-bottom: 1px solid var(--grid);
	}
	.ban-name {
		display: grid;
		flex: 1;
		min-width: 0;
	}
	.small-btn {
		padding: 3px 9px;
		font-size: 0.8rem;
	}
	.create {
		margin-top: 8px;
	}
	.key {
		margin: 4px 0 16px;
		padding: 14px 16px;
		border-radius: 10px;
		background: var(--surface-2);
	}
	pre {
		margin: 0 0 10px;
		overflow-x: auto;
	}
	pre code {
		display: block;
		padding: 10px;
		word-break: normal;
	}
	.danger-zone {
		margin-top: 18px;
		padding-top: 14px;
		border-top: 1px solid var(--grid);
	}
	form + form {
		margin-top: 0;
	}
	.layout {
		display: grid;
		grid-template-columns: 220px minmax(0, 1fr);
		gap: 28px;
		align-items: start;
	}
	nav {
		display: grid;
		gap: 2px;
		position: sticky;
		top: 20px;
	}
	.group {
		margin: 14px 0 4px 10px;
		font-size: 0.75rem;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--muted);
	}
	.group:first-child {
		margin-top: 0;
	}
	nav a {
		color: var(--ink-2);
		text-decoration: none;
		padding: 7px 10px;
		border-radius: 6px;
		font-size: 0.9rem;
	}
	nav a:hover {
		background: var(--surface);
		color: var(--ink);
	}
	nav a[aria-current] {
		background: var(--surface-2);
		color: var(--ink);
	}
	.dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--critical);
		display: inline-block;
		margin-left: 6px;
		vertical-align: middle;
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.panel {
		padding: 24px 28px;
		max-width: 760px;
	}
	.panel.wide {
		max-width: none;
	}
	@media (max-width: 760px) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
			gap: 14px;
		}
		nav {
			position: static;
			display: flex;
			flex-wrap: wrap;
			gap: 4px;
		}
		.group {
			display: none;
		}
		nav a {
			background: var(--surface);
		}
		.panel {
			padding: 18px 20px;
		}
	}
</style>
