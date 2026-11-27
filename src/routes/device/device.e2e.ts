import { expect, test, type BrowserContext } from '@playwright/test';
import { desc, eq } from 'drizzle-orm';
import { createDeviceLink, peekDeviceLink, SESSION_COOKIE } from '#lib/server/auth/index.ts';
import { deviceLinks, sessions, type User } from '#lib/server/db/schema.ts';
import { seedDb, seedUser, signIn } from '../../../e2e/seed.ts';

const MINUTE = 60 * 1000;
/** The screen for a link that no longer works, which only a signed-out browser is shown. */
const DEAD = "You're not signed in on this device";

function linkFor(user: User, options: { short?: boolean } = {}): string {
	return createDeviceLink(seedDb(), user.id, { ttlMs: 15 * MINUTE, ...options }, Date.now());
}

function usedAt(user: User): number | null | undefined {
	return seedDb()
		.select()
		.from(deviceLinks)
		.where(eq(deviceLinks.userId, user.id))
		.orderBy(desc(deviceLinks.createdAt))
		.get()?.usedAt;
}

async function hasSession(context: BrowserContext): Promise<boolean> {
	return (await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE);
}

test('device link: GET does not sign in, POST does', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	const token = linkFor(ana);

	await page.goto(`/device/${token}`);

	await expect(page.getByRole('heading', { name: 'Sign in as Ana' })).toBeVisible();
	expect(await hasSession(context)).toBe(false);
	expect(usedAt(ana)).toBeNull();
	await page.goto('/');
	await expect(page).toHaveURL('/welcome');

	await page.goto(`/device/${token}`);
	await page.getByRole('button', { name: 'Sign in as Ana' }).click();

	await expect(page).toHaveURL('/');
	await expect(page.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
	expect(await hasSession(context)).toBe(true);
	expect(usedAt(ana)).toEqual(expect.any(Number));
});

test('a used link explains how to get a new one, or goes to the feed where signed in', async ({
	page,
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const token = linkFor(ana);
	await page.goto(`/device/${token}`);
	await page.getByRole('button', { name: 'Sign in as Ana' }).click();
	await expect(page).toHaveURL('/');

	// Where a session exists (an installed app reopening its start address): straight to the feed.
	await page.goto(`/device/${token}`);
	await expect(page).toHaveURL('/');
	await expect(page.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();

	const other = await browser.newContext();
	const otherPage = await other.newPage();
	await otherPage.goto(`/device/${token}`);
	// On a browser that is not signed in: what to do first (an app on the Home Screen lands here
	// on every launch once its person has signed out, and it cannot open a new link), then what
	// became of the link. Never "you need an invite".
	await expect(otherPage.getByRole('heading', { name: DEAD })).toBeVisible();
	await expect(otherPage.getByText("This sign-in link can't be used any more")).toBeVisible();
	await expect(otherPage.getByText('open Settings → Add another device')).toBeVisible();
	await expect(otherPage.getByText(/invite/i)).toHaveCount(0);
	await expect(otherPage.getByRole('button')).toHaveCount(0);
	const way = otherPage.getByRole('link', { name: 'Type a sign-in code' });
	expect((await way.boundingBox())?.height).toBeGreaterThanOrEqual(44);
	await way.click();
	await expect(otherPage).toHaveURL('/welcome');
	await expect(otherPage.getByRole('textbox', { name: 'Sign-in code' })).toBeVisible();
	await other.close();
});

test('a link for someone else replaces the session on this browser', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	await signIn(context, bob);

	await page.goto(`/device/${linkFor(ana)}`);
	// The same warning as signing out: Bob may not be able to get back in.
	await expect(
		page.getByText("To get back in as Bob you'll need a sign-in link from another device")
	).toBeVisible();
	await page.getByRole('button', { name: 'Sign in as Ana' }).click();

	await expect(page).toHaveURL('/');
	await expect(page.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
	const bobSession = seedDb().select().from(sessions).where(eq(sessions.userId, bob.id)).get();
	expect(bobSession?.revokedAt).toEqual(expect.any(Number));
});

test('a live link for the person already signed in goes straight to the feed, unused', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);

	// An installed app that shares the browser's cookies opens its start address like this on
	// every launch: there is nobody to sign in and nothing to ask.
	await page.goto(`/device/${linkFor(ana)}`);

	await expect(page).toHaveURL('/');
	await expect(page.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
	const all = seedDb().select().from(sessions).where(eq(sessions.userId, ana.id)).all();
	expect(all).toHaveLength(1);
	expect(all[0].revokedAt).toBeNull();
	// A GET uses nothing up: the link still works on the device it was meant for.
	expect(usedAt(ana)).toBeNull();
});

test('a typed sign-in code is not accepted as a link', async ({ page, request, baseURL }) => {
	const ana = seedUser({ displayName: 'Ana' });
	const code = linkFor(ana, { short: true });

	await page.goto(`/device/${code}`);
	await expect(page.getByRole('heading', { name: DEAD })).toBeVisible();

	const response = await request.post(`/device/${code}?/signIn`, {
		form: { confirm: 'yes' },
		headers: { origin: baseURL! }
	});
	expect(response.status()).toBe(410);
	// Still unused: neither request touched it.
	expect(peekDeviceLink(seedDb(), code, Date.now())).toBe('Ana');
});
