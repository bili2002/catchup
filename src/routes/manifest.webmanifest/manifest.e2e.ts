import { expect, test, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import {
	createDeviceLink,
	createSession,
	peekDeviceLink,
	redeemDeviceLink
} from '#lib/server/auth/index.ts';
import { MANIFEST_CODE_COOKIE, manifestCodeFor } from '#lib/server/auth/manifest-code.ts';
import { deviceLinks, sessions, type User } from '#lib/server/db/schema.ts';
import { seedDb, seedUser, signIn } from '../../../e2e/seed.ts';

const IPHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const MINUTE = 60 * 1000;

/** A manifest code as a signed-in page would get it, for a session of `user`'s made here. */
function manifestCodeOf(user: User): string {
	createSession(seedDb(), user.id, Date.now());
	const session = seedDb().select().from(sessions).where(eq(sessions.userId, user.id)).get();
	const made = manifestCodeFor(
		seedDb(),
		{ userId: user.id, sessionId: session!.id, held: undefined },
		Date.now()
	);
	return made.code!;
}

/** The `c` of the page's manifest link, or null when the link carries none. */
async function codeInManifestLink(page: Page): Promise<string | null> {
	const href = await page.locator('link[rel="manifest"]').getAttribute('href');
	const url = new URL(href!, page.url());
	expect(url.pathname).toBe('/manifest.webmanifest');
	return url.searchParams.get('c');
}

function linksOf(user: User) {
	return seedDb().select().from(deviceLinks).where(eq(deviceLinks.userId, user.id)).all();
}

test('the manifest describes an app that starts at the feed, and nobody may keep a copy', async ({
	request
}) => {
	// No cookies: this is how a browser fetches a manifest.
	const response = await request.get('/manifest.webmanifest');

	expect(response.status()).toBe(200);
	expect(response.headers()['content-type']).toBe('application/manifest+json');
	expect(response.headers()['cache-control']).toBe('private, no-store');
	const manifest = (await response.json()) as Record<string, unknown>;
	expect(manifest).toMatchObject({
		name: 'Catchup',
		short_name: 'Catchup',
		id: '/',
		start_url: '/',
		scope: '/',
		display: 'standalone',
		theme_color: '#f6f5f1',
		background_color: '#f6f5f1'
	});

	const icons = manifest.icons as { src: string; sizes: string; purpose: string }[];
	expect(icons.map((icon) => `${icon.sizes} ${icon.purpose}`)).toEqual([
		'192x192 any',
		'512x512 any',
		'512x512 maskable'
	]);
	for (const src of [...icons.map((icon) => icon.src), '/icons/apple-touch-icon.png']) {
		const icon = await request.get(src);
		expect(icon.status(), src).toBe(200);
		expect(icon.headers()['content-type'], src).toBe('image/png');
	}
});

test('the start address carries the code only while it is a live manifest code', async ({
	request
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const code = manifestCodeOf(ana);
	const startUrl = async (c: string) => {
		const response = await request.get(`/manifest.webmanifest?c=${encodeURIComponent(c)}`);
		expect(response.headers()['cache-control']).toBe('private, no-store');
		const manifest = (await response.json()) as { id: string; start_url: string; scope: string };
		// Whatever the start address, it is the same app and the whole site is inside it.
		expect(manifest).toMatchObject({ id: '/', scope: '/' });
		return manifest.start_url;
	};

	expect(await startUrl(code)).toBe(`/device/${code}`);
	// Asking changed nothing.
	expect(peekDeviceLink(seedDb(), code, Date.now())).toBe('Ana');

	// Never a typed sign-in code (the manifest must not confirm guesses at one), nor an
	// "add another device" link, nor something made up.
	const typed = createDeviceLink(seedDb(), ana.id, { ttlMs: 10 * MINUTE, short: true }, Date.now());
	const fromSettings = createDeviceLink(seedDb(), ana.id, { ttlMs: 15 * MINUTE }, Date.now());
	expect(await startUrl(typed)).toBe('/');
	expect(await startUrl(fromSettings)).toBe('/');
	expect(await startUrl('made-up')).toBe('/');
	expect(await startUrl('')).toBe('/');

	// Used up: the app that was installed with it starts at the feed from now on.
	redeemDeviceLink(seedDb(), code, Date.now());
	expect(await startUrl(code)).toBe('/');
});

test.describe('on an iPhone', () => {
	test.use({ userAgent: IPHONE });

	test('a signed-in page hands its person to the Home Screen app through the manifest address', async ({
		page,
		context,
		browser,
		playwright,
		baseURL
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		const response = await page.goto('/');

		// The page that carries the code stays out of shared caches.
		expect(response?.headers()['cache-control']).toBe('private, no-cache');
		const code = await codeInManifestLink(page);
		expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
		// Kept between page views in a cookie that scripts cannot read.
		const cookie = (await context.cookies()).find((c) => c.name === MANIFEST_CODE_COOKIE);
		expect(cookie).toMatchObject({ value: code, httpOnly: true, sameSite: 'Lax' });
		expect(page.url()).not.toContain(code!);

		// The same one on every page view: nothing new is made.
		await page.goto('/settings');
		expect(await codeInManifestLink(page)).toBe(code);
		await page.reload();
		expect(await codeInManifestLink(page)).toBe(code);
		expect(linksOf(ana)).toHaveLength(1);

		// "Add to Home Screen": the phone fetches the manifest without cookies...
		const phone = await playwright.request.newContext({ baseURL });
		const manifest = (await (await phone.get(`/manifest.webmanifest?c=${code}`)).json()) as {
			start_url: string;
		};
		expect(manifest.start_url).toBe(`/device/${code}`);
		await phone.dispose();

		// ...and the app, with storage of its own, starts there: one tap and it is Ana's.
		const app = await browser.newContext({ userAgent: IPHONE });
		const appPage = await app.newPage();
		await appPage.goto(manifest.start_url);
		await expect(appPage.getByRole('heading', { name: 'Sign in as Ana' })).toBeVisible();
		await appPage.getByRole('button', { name: 'Sign in as Ana' }).click();
		await expect(appPage).toHaveURL('/');
		await expect(appPage.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();

		// Every later launch opens the same start address: straight to the feed.
		await appPage.goto(manifest.start_url);
		await expect(appPage).toHaveURL('/');
		await expect(appPage.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
		await app.close();

		// Back in Safari the used code is replaced, so adding the app again would work too.
		await page.reload();
		const next = await codeInManifestLink(page);
		expect(next).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(next).not.toBe(code);
	});

	test('signing out kills the code and takes it out of the browser', async ({
		page,
		context,
		request
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings');
		const code = await codeInManifestLink(page);
		expect(peekDeviceLink(seedDb(), code!, Date.now())).toBe('Ana');

		await page.getByText('Sign out of this device').click();
		await page.getByRole('button', { name: 'Sign out', exact: true }).click();
		await expect(page).toHaveURL('/welcome');

		expect(await codeInManifestLink(page)).toBeNull();
		expect(peekDeviceLink(seedDb(), code!, Date.now())).toBeNull();
		const manifest = (await (await request.get(`/manifest.webmanifest?c=${code}`)).json()) as {
			start_url: string;
		};
		expect(manifest.start_url).toBe('/');
		const cookies = await context.cookies();
		expect(cookies.find((c) => c.name === MANIFEST_CODE_COOKIE)).toBeUndefined();
	});
});

// Named outright: the test must not depend on what the machine running it calls itself.
const SHARES_COOKIES = {
	'Chrome on Android':
		'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
	'Chrome on Windows':
		'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
	'Chrome on a Mac':
		'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
};

for (const [browserName, userAgent] of Object.entries(SHARES_COOKIES)) {
	test.describe(`in ${browserName}`, () => {
		test.use({ userAgent });

		test('an installed app shares the browser’s cookies, so no code is made at all', async ({
			page,
			context
		}) => {
			const ana = seedUser({ displayName: 'Ana' });
			await signIn(context, ana);
			await page.goto('/');

			await expect(page.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
			expect(await codeInManifestLink(page)).toBeNull();
			expect(linksOf(ana)).toHaveLength(0);
			const cookies = await context.cookies();
			expect(cookies.find((c) => c.name === MANIFEST_CODE_COOKIE)).toBeUndefined();
		});
	});
}

test('a signed-out page links to the plain manifest and names its icons', async ({ page }) => {
	const response = await page.goto('/welcome');

	expect(await codeInManifestLink(page)).toBeNull();
	// Not signed in: nothing about this page is private.
	expect(response?.headers()['cache-control']).toBeUndefined();
	await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
		'href',
		/icons\/apple-touch-icon\.png$/
	);
	await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /icons\/icon-192\.png$/);
	await expect(page.locator('meta[name="theme-color"]')).toHaveCount(2);
});
