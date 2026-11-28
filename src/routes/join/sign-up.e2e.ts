import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { friendships, users } from '#lib/server/db/schema.ts';
import { areFriends, listFriends } from '#lib/server/friends/index.ts';
import { fillJoinForm, HASH_TIMEOUT, tapAndWait, uniqueUsername } from '../../../e2e/accounts.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { seedDb, seedSlot, seedUser } from '../../../e2e/seed.ts';
import { rangeAndDay, title, tomorrowAt } from '../slots/[id]/slot-test-helpers.ts';

// See THE SIGN-UP BUDGET in e2e/accounts.ts: this file signs up TWO people per run (the first
// and the last test). The test without scripts is refused at the bot check, which counts nothing.

/** The person with `username`, as stored. */
function stored(username: string) {
	return seedDb().select().from(users).where(eq(users.username, username.toLowerCase())).get();
}

test('from the sign-in screen, create an account: signed in, nobody’s friend, not the owner', async ({
	page
}) => {
	// Somebody exists already, as on every running Catchup: the first person comes by the setup link.
	seedUser({ displayName: 'Ana', isAdmin: true });

	await page.goto('/welcome');
	await page.getByRole('link', { name: 'Create an account' }).click();
	await expect(page).toHaveURL('/join');
	await hydrated(page);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Create an account');
	await expect(page.getByRole('textbox')).toHaveCount(3);
	await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute(
		'autocomplete',
		'new-password'
	);
	// The bot check shows nothing, and there is no line to read before anything is wrong.
	await expect(page.getByText(/robot|JavaScript|Checking/).filter({ visible: true })).toHaveCount(
		0
	);

	const username = await fillJoinForm(page, 'Mira', uniqueUsername('mira'));
	await tapAndWait(page, page.getByRole('button', { name: 'Join' }));

	await expect(page).toHaveURL('/', { timeout: HASH_TIMEOUT });
	await expect(page.getByRole('heading', { name: 'Hi, Mira' })).toBeVisible();
	// The feed of somebody with no friends yet: what it is for, and the way to change that.
	await expect(page.getByRole('link', { name: 'Share your link', exact: true })).toBeVisible();
	const mira = stored(username);
	expect(mira).toMatchObject({ displayName: 'Mira', isAdmin: false });
	expect(
		seedDb()
			.select()
			.from(friendships)
			.all()
			.filter((row) => row.userA === mira?.id || row.userB === mira?.id)
	).toEqual([]);

	await page.goto('/friends');
	await expect(page.getByText('Nobody here yet.')).toBeVisible();
	await page.goto('/settings');
	await expect(page.getByRole('heading', { name: 'People' })).toHaveCount(0);
});

test.describe('without scripts', () => {
	test.use({ javaScriptEnabled: false });

	test('the page says an account needs JavaScript, and a post is refused with nothing created', async ({
		page
	}) => {
		seedUser({ displayName: 'Ana' });
		await page.goto('/join?next=%2Ffriends');

		// Playwright's browser without scripts does not draw `<noscript>`, so what is checked is that
		// the line is in the page; a browser with scripts off shows it.
		expect(await page.content()).toMatch(
			/<noscript>.*Creating an account needs JavaScript\..*<\/noscript>/s
		);
		const username = await fillJoinForm(page, 'Teo', uniqueUsername('teo'));
		await page.getByRole('button', { name: 'Join' }).click();

		await expect(page.getByRole('status')).toHaveText("Couldn't check this browser. Try again.");
		// What was typed is kept (never the password), and so is where it was going.
		await expect(page.getByLabel('Your name')).toHaveValue('Teo');
		await expect(page.getByLabel('Username')).toHaveValue(username);
		await expect(page.locator('input[name="next"]')).toHaveValue('/friends');
		expect(stored(username)).toBeUndefined();
	});
});

test('from a shared slot link, through "Sign in" and "Create an account": back on the slot once connected', async ({
	page
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const slot = seedSlot(ana, { startsAt: tomorrowAt(18) });

	await page.goto(`/slots/${slot.id}?via=${ana.inviteToken}`);
	await hydrated(page);
	await expect(title(page)).toHaveText('Ana invited you');
	await page.getByText('Already joined?').getByRole('link', { name: 'Sign in' }).click();
	await expect(page).toHaveURL((url) => url.pathname === '/welcome');
	await page.getByRole('link', { name: 'Create an account' }).click();
	await expect(page).toHaveURL((url) => url.pathname === '/join');
	await hydrated(page);

	const username = await fillJoinForm(page, 'Niko', uniqueUsername('niko'));
	await tapAndWait(page, page.getByRole('button', { name: 'Join' }));

	// Signed up, and not connected by that alone: back on Ana's link, one button.
	await expect(title(page)).toHaveText('Ana invited you', { timeout: HASH_TIMEOUT });
	const niko = stored(username);
	expect(niko).toMatchObject({ isAdmin: false });
	expect(areFriends(seedDb(), ana.id, niko!.id)).toBe(false);

	await page.getByRole('button', { name: 'Connect with Ana' }).click();

	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(title(page)).toHaveText(`Ana is free ${rangeAndDay(slot)}`);
	expect(listFriends(seedDb(), niko!.id).map((friend) => friend.id)).toEqual([ana.id]);
});
