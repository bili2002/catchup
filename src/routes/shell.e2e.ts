import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { revokeSession } from '#lib/server/auth/index.ts';
import { sessions, users } from '#lib/server/db/schema.ts';
import { seedDb, seedSlot, seedUser, signIn } from '../../e2e/seed.ts';
import { tomorrowAt } from './slots/[id]/slot-test-helpers.ts';

test('a signed-out visitor lands on the sign-in screen', async ({ page }) => {
	await page.goto('/');

	await expect(page).toHaveURL('/welcome');
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
	await expect(page.getByLabel('Username')).toBeVisible();
	await expect(page.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
		'href',
		'/join'
	);
	await expect(page.getByRole('navigation')).toHaveCount(0);
	await expect(page.getByRole('link', { name: "I'm free" })).toHaveCount(0);
});

test('a signed-in person sees the app shell', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/');

	await expect(page).toHaveURL('/');
	await expect(page.getByRole('banner').getByRole('link', { name: 'Catchup' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();

	const nav = page.getByRole('navigation', { name: 'Main' });
	await expect(nav.getByRole('link', { name: 'Feed' })).toHaveAttribute('href', '/');
	await expect(nav.getByRole('link', { name: 'Feed' })).toHaveAttribute('aria-current', 'page');
	await expect(nav.getByRole('link', { name: 'Friends' })).toHaveAttribute('href', '/friends');
	await expect(nav.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
	await expect(page.getByRole('link', { name: "I'm free" })).toHaveAttribute('href', '/new');
});

test('"I\'m free" floats over every tab, and not over a catch-up\'s own page', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const slot = seedSlot(ana, { startsAt: tomorrowAt(18) });
	await signIn(context, ana);
	const free = page.getByRole('link', { name: "I'm free", exact: true });
	const nav = page.getByRole('navigation', { name: 'Main' });

	for (const path of ['/', '/week', '/friends', '/settings']) {
		await page.goto(path);
		await expect(free, path).toBeVisible();
	}
	// On a catch-up's page, whatever it shows, the bar stays and the button does not: it would
	// lie over the chat's field and Send. Nor is room kept for it under the page.
	for (const path of [`/slots/${slot.id}`, '/slots/no-such-catch-up']) {
		await page.goto(path);
		await expect(nav.getByRole('link', { name: 'Feed' }), path).toBeVisible();
		await expect(free, path).toHaveCount(0);
		await expect(page.getByRole('main'), path).toHaveCSS('padding-bottom', '32px');
	}
	// Back on a tab through the bar, without a reload, it is there again.
	await nav.getByRole('link', { name: 'Feed' }).click();
	await expect(free).toBeVisible();
});

test('the layout reports the browser time zone and the server stores it', async ({ browser }) => {
	const context = await browser.newContext({ timezoneId: 'Europe/Sofia' });
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	const page = await context.newPage();
	await page.goto('/');

	await expect
		.poll(async () => (await context.cookies()).find((cookie) => cookie.name === 'tz')?.value)
		.toBe('Europe%2FSofia');
	// The layout reloads its data once the cookie is set; that request stores the zone.
	await expect
		.poll(() => seedDb().select().from(users).where(eq(users.id, ana.id)).get()?.tz)
		.toBe('Europe/Sofia');
	await context.close();
});

test('using a session after an hour notes the visit and renews the cookie for a year', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
	seedDb()
		.update(sessions)
		.set({ lastSeenAt: twoHoursAgo })
		.where(eq(sessions.userId, ana.id))
		.run();

	const first = await page.goto('/');
	const setCookie = (await first?.headerValue('set-cookie')) ?? '';
	expect(setCookie).toContain('catchup_session=');
	expect(setCookie).toContain('Max-Age=31536000');
	expect(setCookie).toContain('HttpOnly');
	const session = seedDb().select().from(sessions).where(eq(sessions.userId, ana.id)).get();
	expect(session?.lastSeenAt).toBeGreaterThan(twoHoursAgo);

	// Within the same hour nothing is written again.
	const second = await page.goto('/');
	expect(await second?.headerValue('set-cookie')).toBeNull();
});

test('a revoked session is signed out', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();

	const session = seedDb().select().from(sessions).where(eq(sessions.userId, ana.id)).get();
	revokeSession(seedDb(), session!.id, Date.now());
	await page.goto('/');

	await expect(page).toHaveURL('/welcome');
	const cookies = await context.cookies();
	expect(cookies.find((cookie) => cookie.name === 'catchup_session')).toBeUndefined();
});

test('an unknown address gets the friendly not-found page', async ({ page }) => {
	const response = await page.goto('/no-such-page');

	expect(response?.status()).toBe(404);
	await expect(
		page.getByRole('heading', { name: "There's nothing at this address" })
	).toBeVisible();
	await expect(page.getByRole('link', { name: 'Back to Catchup' })).toBeVisible();
});

test('the health check answers after a query', async ({ request }) => {
	const response = await request.get('/health');

	expect(response.status()).toBe(200);
	expect(await response.json()).toEqual({ ok: true });
});
