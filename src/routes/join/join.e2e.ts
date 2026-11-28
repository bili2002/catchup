import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { users } from '#lib/server/db/schema.ts';
import { areFriends, listFriends } from '#lib/server/friends/index.ts';
import {
	fillJoinForm,
	HASH_TIMEOUT,
	holdPosts,
	PASSWORD,
	tapAndWait,
	uniqueUsername
} from '../../../e2e/accounts.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { befriend, seedDb, seedUser, signIn } from '../../../e2e/seed.ts';

const ALREADY_JOINED = 'Already joined? Sign in';
const INVALID = 'This invite link is no longer valid — ask your friend for a new one.';

test('open an invite link, type a name, username and password, land on the feed shell', async ({
	browser
}) => {
	const context = await browser.newContext({ timezoneId: 'Europe/Sofia' });
	const page = await context.newPage();
	const ana = seedUser({ displayName: 'Ana' });

	await page.goto(`/join/${ana.inviteToken}`);
	await hydrated(page);

	await expect(page.getByRole('heading', { name: 'Ana invited you' })).toBeVisible();
	await expect(page.getByText(ALREADY_JOINED)).toBeVisible();
	await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
		'href',
		`/welcome?next=${encodeURIComponent(`/join/${ana.inviteToken}`)}`
	);
	// A name, a username and a password, set up so that a phone offers to make and save one, and
	// nothing else to fill in.
	await expect(page.getByRole('textbox')).toHaveCount(3);
	await expect(page.getByLabel('Your name')).toHaveAttribute('autocomplete', 'name');
	await expect(page.getByLabel('Username')).toHaveAttribute('autocomplete', 'username');
	await expect(page.getByLabel('Username')).toHaveAttribute('autocapitalize', 'none');
	await expect(page.getByLabel('Username')).toHaveAttribute('autocorrect', 'off');
	await expect(page.getByLabel('Username')).toHaveAttribute('spellcheck', 'false');
	const password = page.getByLabel('Password', { exact: true });
	await expect(password).toHaveAttribute('autocomplete', 'new-password');
	// No line about what a username or a password must be like: a rule is shown when it is broken.
	await expect(page.getByText(/characters|For signing in/)).toHaveCount(0);

	const username = await fillJoinForm(page, 'Bob', uniqueUsername('Bob'));
	// What was typed can be looked at, and hidden again.
	await expect(password).toHaveAttribute('type', 'password');
	await page.getByRole('button', { name: 'Show password' }).click();
	await expect(password).toHaveAttribute('type', 'text');
	await expect(password).toHaveValue(PASSWORD);
	await page.getByRole('button', { name: 'Hide password' }).click();
	await expect(password).toHaveAttribute('type', 'password');

	const release = await holdPosts(page);
	const join = page.getByRole('button', { name: 'Join' });
	await join.click();
	// While the join is on its way: the button says it is busy without going `disabled`, so focus
	// stays on it, and nothing that was typed is touched.
	await expect(join).toHaveAttribute('aria-disabled', 'true');
	await expect(join).not.toHaveAttribute('disabled');
	await expect(join).toBeFocused();
	await expect(page.getByLabel('Your name')).toHaveValue('Bob');
	await expect(page.getByLabel('Username')).toHaveValue(username);
	await expect(password).toHaveValue(PASSWORD);
	release();

	await expect(page).toHaveURL('/', { timeout: HASH_TIMEOUT });
	await expect(page.getByRole('heading', { name: 'Hi, Bob' })).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();

	const friends = listFriends(seedDb(), ana.id);
	expect(friends.map((friend) => friend.displayName)).toEqual(['Bob']);
	const bob = seedDb().select().from(users).where(eq(users.id, friends[0].id)).get();
	expect(bob?.tz).toBe('Europe/Sofia');
	// Stored as the app compares usernames: lower case. Never the one who can make reset links.
	expect(bob).toMatchObject({ username: username.toLowerCase(), isAdmin: false });
	await context.close();
});

test('a refused name is explained under its field, and everything typed is kept', async ({
	page
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const tooLong = 'B'.repeat(41);
	await page.goto(`/join/${ana.inviteToken}`);
	await hydrated(page);

	const username = await fillJoinForm(page, tooLong, uniqueUsername('bob'));
	await page.getByRole('button', { name: 'Join' }).click();

	const name = page.getByLabel('Your name');
	await expect(page.locator('#name-error')).toHaveText('Keep your name to 40 characters or fewer');
	await expect(name).toHaveValue(tooLong);
	await expect(name).toHaveAttribute('aria-invalid', 'true');
	await expect(name).toBeFocused();
	await expect(page.getByLabel('Username')).toHaveValue(username);
	// With scripts the page is not drawn again, so the password is still there to send again.
	await expect(page.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
	expect(listFriends(seedDb(), ana.id)).toEqual([]);
});

test('a username somebody has says so under its field, with the way to sign in instead, and creates nobody', async ({
	page
}) => {
	const taken = uniqueUsername('mira');
	const ana = seedUser({ displayName: 'Ana' });
	seedUser({ displayName: 'Mira', username: taken });
	const next = '/friends';
	await page.goto(`/join/${ana.inviteToken}?next=${encodeURIComponent(next)}`);
	await hydrated(page);

	// Typed with capitals: it is the same username.
	await fillJoinForm(page, 'Mira', taken.toUpperCase());
	await page.getByRole('button', { name: 'Join' }).click();

	await expect(page.locator('#username-error')).toHaveText(
		"That one is taken. Pick another, or if it's yours, sign in"
	);
	await expect(page.getByLabel('Username')).toBeFocused();
	await expect(page.getByLabel('Username')).toHaveValue(taken.toUpperCase());
	await expect(page.getByLabel('Your name')).toHaveValue('Mira');
	await expect(page.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
	expect(listFriends(seedDb(), ana.id)).toEqual([]);

	// The way to sign in comes back to this link, and through it to where the link was going.
	const signIn = page.locator('#username-error').getByRole('link', { name: 'sign in' });
	// It is how one person avoids becoming two: as easy to hit as any button.
	expect((await signIn.boundingBox())?.height).toBeGreaterThanOrEqual(44);
	await signIn.click();
	await expect(page).toHaveURL(
		(url) =>
			url.pathname === '/welcome' &&
			url.searchParams.get('next') === `/join/${ana.inviteToken}?next=${encodeURIComponent(next)}`
	);
	await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('a broken rule for the username or the password is said under that field, only then; once put right, joining still goes where the link was going', async ({
	page
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await page.goto(`/join/${ana.inviteToken}?next=%2Ffriends`);
	await hydrated(page);

	await fillJoinForm(page, 'Bob', 'bob b');
	await page.getByRole('button', { name: 'Join' }).click();
	await expect(page.locator('#username-error')).toHaveText(
		'No spaces or @: letters, numbers, dot, dash'
	);
	await expect(page.locator('#password-error')).toHaveCount(0);

	await page.getByLabel('Username').fill(uniqueUsername('bob'));
	await page.getByLabel('Password', { exact: true }).fill('too-shr');
	await page.getByRole('button', { name: 'Join' }).click();
	await expect(page.locator('#password-error')).toHaveText('8 characters or more');
	await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
	await expect(page.locator('#username-error')).toHaveCount(0);
	expect(listFriends(seedDb(), ana.id)).toEqual([]);

	// The refusals were shown at the form's own address, which has no `?next=`: it is not lost.
	await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
	await tapAndWait(page, page.getByRole('button', { name: 'Join' }));
	await expect(page).toHaveURL('/friends');
	expect(listFriends(seedDb(), ana.id)).toMatchObject([{ displayName: 'Bob' }]);
});

test('with no signal, a tap on Join keeps the page: everything typed stays, the reason is said and focus is not lost; with a signal again, the same tap joins', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await page.goto(`/join/${ana.inviteToken}`);
	await hydrated(page);
	const username = await fillJoinForm(page, 'Bob');
	const join = page.getByRole('button', { name: 'Join' });

	await context.setOffline(true);
	await join.click();

	await expect(page.getByRole('status')).toHaveText(
		"You're offline, so you haven't joined yet. Tap again in a moment."
	);
	await expect(page.getByRole('status')).toBeVisible();
	await expect(page).toHaveURL(`/join/${ana.inviteToken}`);
	await expect(page.getByLabel('Your name')).toHaveValue('Bob');
	await expect(page.getByLabel('Username')).toHaveValue(username);
	await expect(page.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
	await expect(join).toBeFocused();
	await expect(join).not.toHaveAttribute('aria-disabled');
	expect(listFriends(seedDb(), ana.id)).toEqual([]);

	await context.setOffline(false);
	await tapAndWait(page, join);

	await expect(page).toHaveURL('/');
	expect(listFriends(seedDb(), ana.id)).toMatchObject([{ displayName: 'Bob', username }]);
});

test('tapping Join twice creates one person', async ({ page }) => {
	const ana = seedUser({ displayName: 'Ana' });
	await page.goto(`/join/${ana.inviteToken}`);
	await hydrated(page);

	await fillJoinForm(page, 'Bob');
	await page.getByRole('button', { name: 'Join' }).dblclick();

	await expect(page).toHaveURL('/', { timeout: HASH_TIMEOUT });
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
		await fillJoinForm(page, 'Niko');
		await tapAndWait(page, page.getByRole('button', { name: 'Join' }));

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

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('a refused post comes back with the name and username still in their fields and the password field empty; sent again, it joins and goes where the link was going', async ({
		page
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const username = uniqueUsername('teo');
		await page.goto(`/join/${ana.inviteToken}?next=%2Ffriends`);
		// The Show control needs scripts: without them there is no button that does nothing.
		await expect(page.getByRole('button', { name: 'Show password' })).toHaveCount(0);

		await fillJoinForm(page, 'Teo', username);
		await page.getByLabel('Password', { exact: true }).fill('too-shr');
		await page.getByRole('button', { name: 'Join' }).click();

		await expect(page.locator('#password-error')).toHaveText('8 characters or more');
		await expect(page.getByLabel('Your name')).toHaveValue('Teo');
		await expect(page.getByLabel('Username')).toHaveValue(username);
		// Nothing writes a posted password back into a page.
		await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
		expect(await page.content()).not.toContain('too-shr');
		expect(listFriends(seedDb(), ana.id)).toEqual([]);

		await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
		await tapAndWait(page, page.getByRole('button', { name: 'Join' }));

		// Where the link was going, although the refusal was shown at the form's own address.
		await expect(page).toHaveURL('/friends');
		await expect(page.getByRole('heading', { name: 'Friends', level: 1 })).toBeVisible();
		expect(await page.content()).not.toContain(PASSWORD);
		expect(listFriends(seedDb(), ana.id)).toMatchObject([{ displayName: 'Teo', username }]);
	});
});
