import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { users } from '#lib/server/db/schema.ts';
import { areFriends, listFriends } from '#lib/server/friends/index.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { befriend, seedDb, seedUser, signIn } from '../../../e2e/seed.ts';

const ALREADY_JOINED =
	'Already joined? On the phone or browser you used before, open Settings → Add another device.';
const INVALID = 'This invite link is no longer valid — ask your friend for a new one.';

test('open an invite link, type a name, land on the feed shell', async ({ browser }) => {
	const context = await browser.newContext({ timezoneId: 'Europe/Sofia' });
	const page = await context.newPage();
	const ana = seedUser({ displayName: 'Ana' });

	await page.goto(`/join/${ana.inviteToken}`);
	await hydrated(page);

	await expect(page.getByRole('heading', { name: 'Ana invited you' })).toBeVisible();
	await expect(page.getByText('no password and nothing to install')).toBeVisible();
	await expect(page.getByText(ALREADY_JOINED)).toBeVisible();
	// A name, and nothing else to fill in.
	await expect(page.getByRole('textbox')).toHaveCount(1);

	await page.getByLabel('Your name').fill('Bob');
	await page.getByRole('button', { name: 'Join' }).click();

	await expect(page).toHaveURL('/');
	await expect(page.getByRole('heading', { name: 'Hi, Bob' })).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();

	const friends = listFriends(seedDb(), ana.id);
	expect(friends.map((friend) => friend.displayName)).toEqual(['Bob']);
	const bob = seedDb().select().from(users).where(eq(users.id, friends[0].id)).get();
	expect(bob?.tz).toBe('Europe/Sofia');
	await context.close();
});

test('a refused name is explained and kept in the field', async ({ page }) => {
	const ana = seedUser({ displayName: 'Ana' });
	const tooLong = 'B'.repeat(41);
	await page.goto(`/join/${ana.inviteToken}`);
	await hydrated(page);

	await page.getByLabel('Your name').fill(tooLong);
	await page.getByRole('button', { name: 'Join' }).click();

	await expect(page.getByText('Keep your name to 40 characters or fewer')).toBeVisible();
	await expect(page.getByLabel('Your name')).toHaveValue(tooLong);
	expect(listFriends(seedDb(), ana.id)).toEqual([]);
});

test('tapping Join twice creates one person', async ({ page }) => {
	const ana = seedUser({ displayName: 'Ana' });
	await page.goto(`/join/${ana.inviteToken}`);
	await hydrated(page);

	await page.getByLabel('Your name').fill('Bob');
	await page.getByRole('button', { name: 'Join' }).dblclick();

	await expect(page).toHaveURL('/');
	await expect(page.getByRole('heading', { name: 'Hi, Bob' })).toBeVisible();
	expect(listFriends(seedDb(), ana.id)).toHaveLength(1);
});

test('after joining, `next` is followed only when it is a path on this site', async ({
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana' });

	for (const [next, landsOn] of [
		['/friends', '/friends'],
		['//example.com', '/'],
		['https://example.com/', '/'],
		// Cannot travel in a redirect as it is: the feed, not an error after the account is made.
		['/日', '/']
	]) {
		const context = await browser.newContext();
		const page = await context.newPage();
		await page.goto(`/join/${ana.inviteToken}?next=${encodeURIComponent(next)}`);
		await hydrated(page);
		await page.getByLabel('Your name').fill('Niko');
		await page.getByRole('button', { name: 'Join' }).click();

		await expect(page).toHaveURL(landsOn);
		await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
		await context.close();
	}
});

test('a signed-in person connects with one button and goes on to `next`', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const mira = seedUser({ displayName: 'Mira' });
	await signIn(context, mira);

	await page.goto(`/join/${ana.inviteToken}?next=/friends`);

	await expect(page.getByRole('heading', { name: 'Ana invited you' })).toBeVisible();
	await expect(page.getByRole('textbox')).toHaveCount(0);
	await expect(page.getByText(ALREADY_JOINED)).toHaveCount(0);
	// Opening the link alone connects nobody.
	expect(areFriends(seedDb(), ana.id, mira.id)).toBe(false);

	await page.getByRole('button', { name: 'Connect with Ana' }).click();

	await expect(page).toHaveURL('/friends');
	await expect(page.getByRole('list').getByRole('listitem')).toContainText(['Ana']);
	expect(areFriends(seedDb(), ana.id, mira.id)).toBe(true);
});

test('an existing friend and the link owner are told there is nothing to do', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const teo = seedUser({ displayName: 'Teo' });
	befriend(ana, teo);
	await signIn(context, teo);

	await page.goto(`/join/${ana.inviteToken}`);
	await expect(
		page.getByRole('heading', { name: 'You and Ana are already connected' })
	).toBeVisible();
	await expect(page.getByRole('button')).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Go to the feed' })).toHaveAttribute('href', '/');

	await page.goto(`/join/${teo.inviteToken}`);
	await expect(page.getByRole('heading', { name: 'This is your own invite link' })).toBeVisible();
	await expect(page.getByRole('button')).toHaveCount(0);
	await page.getByRole('link', { name: 'Go to the feed' }).click();
	await expect(page).toHaveURL('/');
});

test('an unknown link says so, and posting to it is never answered with 403', async ({
	page,
	request,
	baseURL
}) => {
	await page.goto('/join/no-such-invite-token');

	await expect(page.getByText(INVALID)).toBeVisible();
	await expect(page.getByText(ALREADY_JOINED)).toBeVisible();
	await expect(page.getByRole('textbox')).toHaveCount(0);

	// 403 is what SvelteKit answers to a cross-site form post; the deploy health check tells the
	// two apart by posting here with the right Origin.
	const response = await request.post('/join/no-such-invite-token?/join', {
		form: { name: 'Bob' },
		headers: { origin: baseURL! }
	});
	expect(response.status()).toBe(404);
	expect(await response.text()).toContain(INVALID);
});
