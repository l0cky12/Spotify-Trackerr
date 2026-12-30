import { expect, test } from '@playwright/test';

test('signed-out requests cannot read data or trust an unknown host', async ({ request }) => {
	const page = await request.get('/settings', { maxRedirects: 0 });
	expect(page.status()).toBe(303);
	expect(page.headers().location).toBe('/login');
	expect((await request.get('/api/search?q=song')).status()).toBe(401);
	expect((await request.get('/login', { headers: { Host: 'untrusted.example' } })).status()).toBe(421);
	const crossOrigin = await request.post('/login?/signup', {
		headers: { Origin: 'http://untrusted.example' },
		form: { username: 'untrusted-user', password: 'test-only-password' }
	});
	expect(crossOrigin.status()).toBe(403);
});

test('signup, import, permissions, logout, and login work in the production build', async ({ page, context, browser, baseURL }) => {
	await page.goto('/login');
	await page.getByLabel('Username', { exact: true }).fill('ci-admin');
	await page.getByLabel('Password', { exact: true }).fill('test-only-password');
	await page.getByRole('button', { name: 'Create account', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
	expect((await context.cookies()).find((c) => c.name === 'session')).toMatchObject({ httpOnly: true, sameSite: 'Lax' });

	await page.emulateMedia({ colorScheme: 'light' });
	await page.goto('/settings?section=prefs');
	const root = page.locator('html');
	await expect(root).toHaveCSS('color-scheme', 'dark');
	const dark = await root.evaluate((el) => getComputedStyle(el).backgroundColor);
	await page.getByRole('radio', { name: 'Light' }).check();
	await expect(root).toHaveCSS('color-scheme', 'light');
	await page.getByRole('button', { name: 'Save preferences' }).click();
	await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked();
	await page.getByRole('radio', { name: 'System' }).check();
	await page.getByRole('button', { name: 'Save preferences' }).click();
	await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
	await page.goto('/');
	await expect(root).toHaveCSS('color-scheme', 'light dark');
	await expect(root).not.toHaveCSS('background-color', dark);
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(root).toHaveCSS('background-color', dark);
	await expect(page.getByRole('heading', { name: 'No listening history yet' })).toBeVisible();
	await page.goto('/settings?section=import');
	const historyFile = {
		name: 'Streaming_History_Audio_ci.json',
		mimeType: 'application/json',
		buffer: Buffer.from(JSON.stringify([{
			ts: new Date(Date.now() - 60_000).toISOString(),
			ms_played: 180_000,
			master_metadata_track_name: 'CI Song',
			master_metadata_album_artist_name: 'CI Artist',
			master_metadata_album_album_name: 'CI Album',
			spotify_track_uri: 'spotify:track:ci-fixture'
		}]))
	};
	await page.locator('input[type=file]').setInputFiles(historyFile);
	await page.getByRole('button', { name: 'Import', exact: true }).click();
	await expect(page.getByText('Added 1 plays.', { exact: true })).toBeVisible();
	await page.locator('input[type=file]').setInputFiles(historyFile);
	await page.getByRole('button', { name: 'Import', exact: true }).click();
	await expect(page.getByText('Added 0 plays.', { exact: true })).toBeVisible();
	await page.goto('/history?range=all');
	await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'CI Song', exact: true })).toBeVisible();
	await page.goto('/?range=all');
	await expect(page.getByRole('heading', { name: 'No listening history yet' })).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Top songs' })).toBeVisible();

	await expect(page.locator('.sleeve .art').first()).toHaveCSS('transition-duration', '0s');
	await page.setViewportSize({ width: 320, height: 740 });
	await expect(page.getByRole('button', { name: /Menu/ })).toBeVisible();
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
	await page.getByRole('button', { name: /Menu/ }).click();
	await page.getByRole('link', { name: 'Settings', exact: true }).click();
	await expect(page.getByRole('button', { name: /Menu/ })).toHaveAttribute('aria-expanded', 'false');
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.goto('/settings?section=admin');
	await page.getByLabel('Username', { exact: true }).fill('ci-reader');
	await page.getByLabel('Password', { exact: true }).fill('test-only-password');
	await page.getByRole('button', { name: 'Create user', exact: true }).click();
	await expect(page.getByRole('row').filter({ hasText: 'ci-reader' })).toBeVisible();
	const reader = await browser.newContext({ baseURL });
	try {
		const login = await reader.request.post('/login?/login', {
			headers: { Origin: baseURL!, Accept: 'text/html' },
			form: { username: 'ci-reader', password: 'test-only-password' },
			maxRedirects: 0
		});
		expect(login.status()).toBe(303);
		expect((await reader.request.get('/history?user=1')).status()).toBe(404);
		const adminAction = await reader.request.post('/settings?/adminSignup', {
			headers: { Origin: baseURL!, Accept: 'text/html' },
			form: { allow: 'on' },
			maxRedirects: 0
		});
		expect(adminAction.status()).toBe(303);
		expect(adminAction.headers().location).toBe('/settings');
	} finally {
		await reader.close();
	}
	await page.reload();
	await expect(page.getByRole('checkbox', { name: 'Anyone can create an account with a username and password' })).not.toBeChecked();

	await page.goto('/settings?section=account');
	await page.getByRole('button', { name: 'Log out', exact: true }).click();
	await expect(page).toHaveURL(/\/login$/);
	expect((await context.cookies()).find((c) => c.name === 'session')).toBeUndefined();
	expect((await page.request.get('/api/search')).status()).toBe(401);
	await page.getByLabel('Username', { exact: true }).fill('ci-admin');
	await page.getByLabel('Password', { exact: true }).fill('wrong-password');
	await page.getByRole('button', { name: 'Log in', exact: true }).click();
	await expect(page.getByText("That username and password don't match.", { exact: true })).toBeVisible();
	await page.getByLabel('Password', { exact: true }).fill('test-only-password');
	await page.getByRole('button', { name: 'Log in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Your listening', exact: true })).toBeVisible();
});

// Uses the account the test above created: sign-up is only open for the first account.
test('banning an artist hides it everywhere until it is unbanned', async ({ page }) => {
	await page.goto('/login');
	await page.getByLabel('Username', { exact: true }).fill('ci-admin');
	await page.getByLabel('Password', { exact: true }).fill('test-only-password');
	await page.getByRole('button', { name: 'Log in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Your listening', exact: true })).toBeVisible();

	const entry = (artist: string, song: string, minutesAgo: number) => ({
		ts: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
		ms_played: 180_000,
		master_metadata_track_name: song,
		master_metadata_album_artist_name: artist,
		master_metadata_album_album_name: `${artist} Album`,
		spotify_track_uri: `spotify:track:${song.replace(/\W/g, '')}`
	});
	await page.goto('/settings?section=import');
	await page.locator('input[type=file]').setInputFiles({
		name: 'Streaming_History_Audio_bans.json',
		mimeType: 'application/json',
		buffer: Buffer.from(JSON.stringify([entry('Banned Band', 'Earworm', 30), entry('Banned Band', 'Earworm', 20), entry('Kept Band', 'Keeper', 10)]))
	});
	await page.getByRole('button', { name: 'Import', exact: true }).click();
	await expect(page.getByText('Added 3 plays.', { exact: true })).toBeVisible();

	await page.goto('/top/artist?range=all');
	await page.getByRole('link', { name: 'Banned Band', exact: false }).first().click();
	await expect(page.getByRole('heading', { name: 'Banned Band', exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Ban artist', exact: true }).click();
	await expect(page.getByText('You banned this artist.', { exact: true })).toBeVisible();
	await page.goto('/history?range=all');
	await expect(page.getByRole('link', { name: 'Earworm', exact: true })).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Keeper', exact: true })).toBeVisible();

	await page.goto('/top/artist?range=all');
	await expect(page.getByRole('link', { name: 'Kept Band', exact: false }).first()).toBeVisible();
	await expect(page.getByRole('link', { name: 'Banned Band', exact: false })).toHaveCount(0);
	await page.goto('/?range=all');
	await expect(page.getByText('Banned Band')).toHaveCount(0);
	expect((await (await page.request.get('/api/search?q=Banned')).json()).artists).toEqual([]);

	await page.goto('/settings?section=bans');
	const row = page.getByRole('listitem').filter({ hasText: 'Banned Band' });
	await expect(row).toBeVisible();
	await row.getByRole('button', { name: 'Unban', exact: true }).click();
	await expect(page.getByText('Nothing banned yet.', { exact: true })).toBeVisible();
	await page.goto('/top/artist?range=all');
	await expect(page.getByRole('link', { name: 'Banned Band', exact: false }).first()).toBeVisible();
});
