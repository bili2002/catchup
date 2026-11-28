import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { users } from '#lib/server/db/schema.ts';
import { areFriends, listFriends } from '#lib/server/friends/index.ts';
import {
	fillJoinForm,
	HASH_TIMEOUT,
	holdPosts,
	PASSWORD,
	signInWith,
	tapAndWait,
	uniqueUsername
} from '../../../e2e/accounts.ts';
import { holdScripts, hydrated } from '../../../e2e/hydration.ts';
import {
	befriend,
	FIXTURE_PASSWORD,
	seedDb,
	seedSlot,
	seedUser,
	signIn
} from '../../../e2e/seed.ts';
import { rangeAndDay, title, tomorrowAt } from '../slots/[id]/slot-test-helpers.ts';

// Signing in with a username and password, on `/welcome`.
//
// See THE HASHING AND WRONG-TRY BUDGET in e2e/accounts.ts: this file types ONE wrong password
// (the test named for it).

// The slot page words times in the browser's zone: pin it, so the expected text can be worked out.
test.use({ timezoneId: 'UTC' });

const WRONG = 'Wrong username or password';

test('join with a username and password, sign out, and sign in again on another browser as the same person', async ({
	page,
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await page.goto(`/join/${ana.inviteToken}`);
	await hydrated(page);
	const username = await fillJoinForm(page, 'Bob');
	await tapAndWait(page, page.getByRole('button', { name: 'Join' }));
	await expect(page.getByRole('heading', { name: 'Hi, Bob' })).toBeVisible();
	// Somebody who chose a username when joining is not asked to choose one.
	await expect(page.getByText('Choose a username and password')).toHaveCount(0);

	await page.goto('/settings');
	await page.getByText('Sign out of this device').click();
	await expect(
		page.getByText("You'll need your username and password to sign back in.")
	).toBeVisible();
	await page.getByRole('button', { name: 'Sign out', exact: true }).click();
	await expect(page).toHaveURL('/welcome');

	// Another phone: nothing of Bob's but what he remembers.
	const other = await browser.newContext();
	const otherPage = await other.newPage();
	await otherPage.goto('/');
	await expect(otherPage).toHaveURL('/welcome');
	await hydrated(otherPage);
	await expect(otherPage.getByRole('heading', { level: 1 })).toHaveText('Sign in');
	// Set up so that a phone offers the saved username and password.
	const usernameField = otherPage.getByLabel('Username');
	await expect(usernameField).toHaveAttribute('autocomplete', 'username');
	await expect(usernameField).toHaveAttribute('autocapitalize', 'none');
	await expect(usernameField).toHaveAttribute('autocorrect', 'off');
	await expect(usernameField).toHaveAttribute('spellcheck', 'false');
	await expect(otherPage.getByLabel('Password', { exact: true })).toHaveAttribute(
		'autocomplete',
		'current-password'
	);
	await expect(
		otherPage.getByText('Forgot? Ask the friend who invited you for your username or a reset link.')
	).toBeVisible();

	// The other way in is open beside the form, with something typed in it.
	await otherPage.getByText('Have a sign-in code?').click();
	const code = otherPage.getByRole('textbox', { name: 'Sign-in code' });
	await code.fill('abcd efgh');
	// Typed as a phone might: a capital first letter and a space after it.
	const typed = `${username[0].toUpperCase()}${username.slice(1)} `;
	await usernameField.fill(typed);
	await otherPage.getByLabel('Password', { exact: true }).fill(PASSWORD);

	const release = await holdPosts(otherPage);
	const send = otherPage.getByRole('button', { name: 'Sign in', exact: true });
	await send.click();
	// While the answer is on its way: the button says it is busy without going `disabled`, so
	// focus stays on it; what was typed stays; and the code's part, which is another form, is
	// neither shut nor emptied.
	await expect(send).toHaveAttribute('aria-disabled', 'true');
	await expect(send).not.toHaveAttribute('disabled');
	await expect(send).toBeFocused();
	await expect(usernameField).toHaveValue(typed);
	await expect(otherPage.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
	await expect(code).toBeVisible();
	await expect(code).toHaveValue('abcd efgh');
	release();

	await expect(otherPage).toHaveURL('/', { timeout: HASH_TIMEOUT });
	await expect(otherPage.getByRole('heading', { name: 'Hi, Bob' })).toBeVisible();
	// The same Bob, not a second one: Ana still has one friend.
	expect(listFriends(seedDb(), ana.id)).toMatchObject([{ displayName: 'Bob', username }]);
	await other.close();
});

test('a wrong password gets one message that names neither field, keeps what was typed, and signs nobody in; a code refused while it was on its way keeps its own reason under its own form, and neither answer removes the other’s; the right password then works', async ({
	page
}) => {
	const username = uniqueUsername('mira');
	seedUser({ displayName: 'Mira', username, password: FIXTURE_PASSWORD });
	await page.goto('/welcome');
	await hydrated(page);
	const refusal = page.locator('#sign-in-refusal');
	const codeRefusal = page.locator('#code-refusal');
	const NOT_A_CODE = 'A sign-in code is 8 letters and digits. Check it and type it again.';
	await expect(refusal).toHaveText('');
	const password = page.getByLabel('Password', { exact: true });
	const send = page.getByRole('button', { name: 'Sign in', exact: true });
	const code = page.getByRole('textbox', { name: 'Sign-in code' });
	const sendCode = page.getByRole('button', { name: 'Sign in with code' });

	// Both forms are sent, and both answers held back. (Not a code at all, so it is refused
	// without being counted as a wrong try.)
	await page.getByText('Have a sign-in code?').click();
	await code.fill('abc');
	await page.getByLabel('Username').fill(username);
	// THE one wrong password this file types (see the top of the file).
	await password.fill('not her password');
	const releaseSignIn = await holdPosts(page, '?/signIn');
	const releaseCode = await holdPosts(page, '?/code');
	await send.click();
	await sendCode.click();
	await expect(send).toHaveAttribute('aria-disabled', 'true');
	await expect(sendCode).toHaveAttribute('aria-disabled', 'true');

	// The code's answer first, with the other still on its way.
	releaseCode();
	await expect(codeRefusal).toHaveText(NOT_A_CODE);
	await expect(refusal).toHaveText('');
	await expect(send).toHaveAttribute('aria-disabled', 'true');

	// Then the password's: each reason is under its own form.
	releaseSignIn();
	await expect(refusal).toHaveText(WRONG, { timeout: HASH_TIMEOUT });
	await expect(password).toBeFocused();
	await expect(codeRefusal).toHaveText(NOT_A_CODE);
	await expect(codeRefusal).toBeVisible();
	await expect(code).toHaveAttribute('aria-invalid', 'true');

	// The other way round: a code refused after the password leaves the password's reason. (The
	// answer has arrived when focus is on the code's field.)
	await sendCode.click();
	await expect(code).toBeFocused();
	await expect(codeRefusal).toHaveText(NOT_A_CODE);
	await expect(refusal).toHaveText(WRONG);
	await expect(refusal).toBeVisible();

	await expect(page).toHaveURL('/welcome');
	await expect(page.getByLabel('Username')).toHaveValue(username);
	await page.goto('/');
	await expect(page).toHaveURL('/welcome');

	await signInWith(page, username, FIXTURE_PASSWORD);

	await expect(page).toHaveURL('/');
	await expect(page.getByRole('heading', { name: 'Hi, Mira' })).toBeVisible();
});

test('a sign-in code typed before the page’s scripts started is still there once they have, in its part, still open', async ({
	page
}) => {
	const start = await holdScripts(page);
	await page.goto('/welcome', { waitUntil: 'domcontentloaded' });
	const code = page.getByRole('textbox', { name: 'Sign-in code' });
	const show = page.getByRole('button', { name: 'Show password' });

	// The page as its HTML arrived: the Home Screen app on a slow connection.
	await page.getByText('Have a sign-in code?').click();
	await code.fill('abcd efgh');
	await page.getByLabel('Username').fill('mira.typed');
	// No script has run yet: the Show control beside the password exists only once they have.
	await expect(show).toHaveCount(0);

	start();
	await hydrated(page);
	await expect(show).toBeVisible();

	await expect(code).toBeVisible();
	await expect(code).toHaveValue('abcd efgh');
	await expect(page.getByLabel('Username')).toHaveValue('mira.typed');
	// The scripts have what they found: the part shuts and opens as before.
	await page.getByText('Have a sign-in code?').click();
	await expect(code).toBeHidden();
	await page.getByText('Have a sign-in code?').click();
	await expect(code).toHaveValue('abcd efgh');
});

test("with no signal, neither form on the sign-in screen loses anything: the code's part stays open, what was typed stays, the reason is said and focus is not lost; nor while a code is on its way", async ({
	page,
	context
}) => {
	const OFFLINE = "You're offline, so you aren't signed in yet. Tap again in a moment.";
	await page.goto('/welcome');
	await hydrated(page);
	const username = page.getByLabel('Username');
	const password = page.getByLabel('Password', { exact: true });
	const code = page.getByRole('textbox', { name: 'Sign-in code' });
	const sendCode = page.getByRole('button', { name: 'Sign in with code' });
	const send = page.getByRole('button', { name: 'Sign in', exact: true });
	await username.fill('mira.typed');
	await password.fill(PASSWORD);
	await page.getByText('Have a sign-in code?').click();
	await code.fill('abcd efgh');

	// The Home Screen case: a code typed where there is no signal.
	await context.setOffline(true);
	await sendCode.click();

	await expect(page.locator('#code-refusal')).toHaveText(OFFLINE);
	await expect(page.locator('#code-refusal')).toBeVisible();
	await expect(code).toBeVisible();
	await expect(code).toHaveValue('abcd efgh');
	await expect(sendCode).toBeFocused();
	await expect(username).toHaveValue('mira.typed');

	// And the username and password, with the code's part open beside them.
	await send.click();

	await expect(page.locator('#sign-in-refusal')).toHaveText(OFFLINE);
	await expect(page.locator('#sign-in-refusal')).toBeVisible();
	await expect(send).toBeFocused();
	await expect(username).toHaveValue('mira.typed');
	await expect(password).toHaveValue(PASSWORD);
	await expect(code).toBeVisible();
	await expect(code).toHaveValue('abcd efgh');
	await expect(page).toHaveURL('/welcome');

	// With a signal: while a code is on its way its part stays open, with the code in it. (Not a
	// code at all, so it is refused without being counted as a wrong try.)
	await context.setOffline(false);
	await code.fill('abc');
	const release = await holdPosts(page);
	await sendCode.click();
	await expect(sendCode).toHaveAttribute('aria-disabled', 'true');
	await expect(sendCode).toBeFocused();
	await expect(code).toBeVisible();
	await expect(code).toHaveValue('abc');
	release();

	await expect(page.locator('#code-refusal')).toHaveText(
		'A sign-in code is 8 letters and digits. Check it and type it again.'
	);
	await expect(page.locator('#code-refusal')).toBeVisible();
	await expect(code).toHaveValue('abc');
	await expect(code).toBeFocused();
	// The other form was not touched by that answer.
	await expect(username).toHaveValue('mira.typed');
	await expect(password).toHaveValue(PASSWORD);
});

test('signed out on a shared slot link, a friend taps "Already joined? Sign in", signs in and lands on the slot: no second person', async ({
	page
}) => {
	const username = uniqueUsername('mira');
	const ana = seedUser({ displayName: 'Ana' });
	const mira = seedUser({ displayName: 'Mira', username, password: FIXTURE_PASSWORD });
	befriend(ana, mira);
	const slot = seedSlot(ana, { startsAt: tomorrowAt(18) });

	await page.goto(`/slots/${slot.id}?via=${ana.inviteToken}`);
	await hydrated(page);
	// The join screen: Mira is somebody who must not type her name here again.
	await expect(title(page)).toHaveText('Ana invited you');
	await page.getByText('Already joined?').getByRole('link', { name: 'Sign in' }).click();

	await expect(page).toHaveURL((url) => url.pathname === '/welcome');
	await signInWith(page, username, FIXTURE_PASSWORD);

	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(title(page)).toHaveText(`Ana is free ${rangeAndDay(slot)}`);
	await expect(page.getByRole('button', { name: 'Claim this call' })).toBeVisible();
	expect(listFriends(seedDb(), ana.id).map((friend) => friend.id)).toEqual([mira.id]);
	expect(seedDb().select().from(users).where(eq(users.username, username)).all()).toHaveLength(1);
});

test('somebody who signs in from a shared link and is not yet the sharer’s friend is asked to connect: signing in alone connects nobody', async ({
	page
}) => {
	const username = uniqueUsername('teo');
	const ana = seedUser({ displayName: 'Ana' });
	const teo = seedUser({ displayName: 'Teo', username, password: FIXTURE_PASSWORD });
	const slot = seedSlot(ana, { startsAt: tomorrowAt(18) });

	await page.goto(`/slots/${slot.id}?via=${ana.inviteToken}`);
	await hydrated(page);
	await page.getByText('Already joined?').getByRole('link', { name: 'Sign in' }).click();
	await signInWith(page, username, FIXTURE_PASSWORD);

	// Back on Ana's link, signed in: one button, and nothing of the slot yet.
	await expect(title(page)).toHaveText('Ana invited you');
	await expect(page.getByRole('textbox')).toHaveCount(0);
	expect(areFriends(seedDb(), ana.id, teo.id)).toBe(false);

	await page.getByRole('button', { name: 'Connect with Ana' }).click();

	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(title(page)).toHaveText(`Ana is free ${rangeAndDay(slot)}`);
	expect(areFriends(seedDb(), ana.id, teo.id)).toBe(true);
});

test('somebody who is signed in already is sent on from the sign-in screen', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);

	await page.goto('/welcome');
	await expect(page).toHaveURL('/');

	await page.goto('/welcome?next=%2Ffriends');
	await expect(page).toHaveURL('/friends');
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('signing in works and goes on to `next`', async ({ page }) => {
		const username = uniqueUsername('niko');
		seedUser({ displayName: 'Niko', username, password: FIXTURE_PASSWORD });
		await page.goto('/welcome?next=%2Ffriends');

		await signInWith(page, username, FIXTURE_PASSWORD);

		await expect(page).toHaveURL('/friends');
		await expect(page.getByRole('heading', { name: 'Friends', level: 1 })).toBeVisible();
		expect(await page.content()).not.toContain(FIXTURE_PASSWORD);
	});
});
