import { expect, test, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { ACCENT_COOKIE, findAccent } from '#lib/accent.ts';
import { deviceLinks, passwords, sessions, users, type User } from '#lib/server/db/schema.ts';
import {
	HASH_TIMEOUT,
	holdPosts,
	PASSWORD,
	signInWith,
	tapAndWait,
	uniqueUsername
} from '../../../e2e/accounts.ts';
import { holdScripts, hydrated } from '../../../e2e/hydration.ts';
import { FIXTURE_PASSWORD, seedDb, seedUser, signIn } from '../../../e2e/seed.ts';

function stored(user: User) {
	return seedDb().select().from(users).where(eq(users.id, user.id)).get()!;
}

const TEAL = findAccent('teal')!;
const BLUE = findAccent('blue')!;
const PINK = findAccent('pink')!;
const PURPLE = findAccent('purple')!;

/** "#2a5db0" as a browser reports a colour it has worked out: "rgb(42, 93, 176)". */
function rgb(hex: string): string {
	const value = parseInt(hex.slice(1), 16);
	return `rgb(${value >> 16}, ${(value >> 8) & 255}, ${value & 255})`;
}

/** A cookie as this device would hold it after picking a colour. */
function colourCookie(value: string) {
	return { name: ACCENT_COOKIE, value, domain: 'localhost', path: '/' };
}

test('a refused phone number shows why and does not stop the name being saved', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/settings');
	await hydrated(page);

	await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Ana');
	// The phone number is the one contact detail, and one line says what it is for.
	await expect(page.getByLabel('Phone number')).toHaveAccessibleDescription(
		'Your friends can quickly call you on WhatsApp.'
	);
	await expect(page.getByLabel('How to reach me')).toHaveCount(0);
	await expect(page.getByText('Only the friend who claims your slot sees this.')).toHaveCount(0);

	await page.getByLabel('Name', { exact: true }).fill('Ana M');
	await page.getByLabel('Phone number').fill('555 0100');
	await page.getByRole('button', { name: 'Save' }).click();

	await expect(page.getByText('Add your country code, e.g. +44')).toBeVisible();
	await expect(page.getByLabel('Phone number')).toHaveValue('555 0100');
	await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Ana M');
	expect(stored(ana)).toMatchObject({ displayName: 'Ana M', phone: null });

	// Making a sign-in link in between leaves the refused number and its reason where they are.
	await page.getByRole('button', { name: 'Make a sign-in link' }).click();
	await expect(page.getByLabel('Your sign-in link')).toHaveValue(/\/device\//);
	await expect(page.getByText('Add your country code, e.g. +44')).toBeVisible();
	await expect(page.getByLabel('Phone number')).toHaveValue('555 0100');

	await page.getByLabel('Phone number').fill('+1 555 0100');
	await page.getByRole('button', { name: 'Save' }).click();

	await expect(page.getByText('Saved.')).toBeVisible();
	await expect(page.getByText('Add your country code')).toHaveCount(0);
	await expect(page.getByLabel('Phone number')).toHaveValue('+15550100');
	expect(stored(ana)).toMatchObject({ displayName: 'Ana M', phone: '+15550100' });
	// And saving leaves the sign-in link on screen.
	await expect(page.getByLabel('Your sign-in link')).toHaveValue(/\/device\//);
});

test('"Add another device" makes a 15-minute link that signs another browser in', async ({
	page,
	context,
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.goto('/settings');
	await hydrated(page);

	await page.getByRole('button', { name: 'Make a sign-in link' }).click();

	const field = page.getByLabel('Your sign-in link');
	await expect(field).toHaveValue(/^http:\/\/localhost:4173\/device\/[\w-]{43}$/);
	const link = await field.inputValue();
	const row = seedDb().select().from(deviceLinks).where(eq(deviceLinks.userId, ana.id)).get()!;
	expect(row.expiresAt - row.createdAt).toBe(15 * 60 * 1000);

	// The copy button copies the bare link, with no share sheet and no sentence around it.
	await page.getByRole('button', { name: 'Copy link' }).click();
	await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);

	const other = await browser.newContext();
	const otherPage = await other.newPage();
	await otherPage.goto(link);
	await otherPage.getByRole('button', { name: 'Sign in as Ana' }).click();
	await expect(otherPage).toHaveURL('/');
	await expect(otherPage.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
	await other.close();
});

test('picking a colour changes buttons and links at once and leaves the rest of the page alone; it is kept on this device for a year, and the server draws every page in it', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/settings');
	await hydrated(page);
	const save = page.getByRole('button', { name: 'Save' });
	const colours = page.getByRole('region', { name: 'Colour' });
	const teal = colours.getByRole('button', { name: 'Teal', exact: true });
	const blue = colours.getByRole('button', { name: 'Blue', exact: true });

	// Eight to choose from. The one in use is the colour the app always had.
	await expect(colours.getByRole('button')).toHaveCount(8);
	await expect(teal).toHaveAttribute('aria-pressed', 'true');
	await expect(save).toHaveCSS('background-color', rgb(TEAL.light.accent));

	// Typed and not saved yet: still there afterwards.
	await page.getByLabel('Name', { exact: true }).fill('Ana M');
	await blue.click();

	await expect(save).toHaveCSS('background-color', rgb(BLUE.light.accent));
	await expect(save).toHaveCSS('color', rgb(BLUE.light.on));
	await expect(
		page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' })
	).toHaveCSS('color', rgb(BLUE.light.accent));
	await expect(blue).toHaveAttribute('aria-pressed', 'true');
	await expect(teal).toHaveAttribute('aria-pressed', 'false');
	await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Ana M');
	await expect(page).toHaveURL('/settings');

	// In the dark, the preset's dark colours.
	await page.emulateMedia({ colorScheme: 'dark' });
	await expect(save).toHaveCSS('background-color', rgb(BLUE.dark.accent));
	await expect(save).toHaveCSS('color', rgb(BLUE.dark.on));
	await page.emulateMedia({ colorScheme: 'light' });

	// A cookie of this device's, out of reach of scripts, for a year.
	const cookie = (await context.cookies()).find((held) => held.name === ACCENT_COOKIE);
	expect(cookie).toMatchObject({ value: 'blue', path: '/', httpOnly: true, sameSite: 'Lax' });
	const days = (cookie!.expires - Date.now() / 1000) / (24 * 60 * 60);
	expect(days).toBeGreaterThan(364);
	expect(days).toBeLessThan(366);

	// The page as the server sends it is already in the colour: there is no moment of the old one.
	const html = await (await context.request.get('/')).text();
	expect(html).toContain(`--accent-light:${BLUE.light.accent}`);
	expect(html).not.toContain(`--accent-light:${TEAL.light.accent}`);
});

test('a colour cookie that names no preset gives the default colour and is not put in the page; a post that names none is refused', async ({
	page,
	context,
	baseURL
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await context.addCookies([colourCookie('no-such-colour-anywhere')]);

	await page.goto('/settings');

	await expect(page.getByRole('button', { name: 'Save' })).toHaveCSS(
		'background-color',
		rgb(TEAL.light.accent)
	);
	await expect(page.getByRole('button', { name: 'Teal', exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	expect(await page.content()).not.toContain('no-such-colour-anywhere');

	// The stylesheet starts from the same colour: with the layout's own values taken away, the
	// button is still the default's, not blank.
	await page.evaluate(() => document.querySelector('.app')?.removeAttribute('style'));
	await expect(page.getByRole('button', { name: 'Save' })).toHaveCSS(
		'background-color',
		rgb(TEAL.light.accent)
	);

	const response = await page.request.post('/settings?/colour', {
		form: { accent: 'no-such-colour-anywhere' },
		headers: { origin: baseURL! }
	});
	expect(response.status()).toBe(400);
	expect(await response.text()).toContain('Pick one of the colours on offer');
	// Nothing was written: the cookie is as it was.
	expect((await context.cookies()).find((held) => held.name === ACCENT_COOKIE)?.value).toBe(
		'no-such-colour-anywhere'
	);
});

test('a signed-out page is drawn in the colour picked on this device', async ({
	page,
	context
}) => {
	await context.addCookies([colourCookie('pink')]);

	await page.goto('/welcome');

	await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCSS(
		'background-color',
		rgb(PINK.light.accent)
	);
});

test('"Sign out of this device" warns first, then revokes the session', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/settings');

	await page.getByText('Sign out of this device').click();
	await expect(
		page.getByText("Choose a username and password first, or you can't sign back in.")
	).toBeVisible();
	expect(
		seedDb().select().from(sessions).where(eq(sessions.userId, ana.id)).get()?.revokedAt
	).toBeNull();

	await page.getByRole('button', { name: 'Sign out', exact: true }).click();

	await expect(page).toHaveURL('/welcome');
	expect(
		seedDb().select().from(sessions).where(eq(sessions.userId, ana.id)).get()?.revokedAt
	).toEqual(expect.any(Number));
	await page.goto('/settings');
	await expect(page).toHaveURL('/welcome');
});

test('a profile post that leaves a field out leaves that field alone, and a reach note it carries is ignored', async ({
	page,
	context,
	baseURL
}) => {
	// A note stored from before the phone number was the only contact detail.
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100', reachNote: 'evenings' });
	await signIn(context, ana);

	const response = await page.request.post('/settings?/profile', {
		form: { displayName: 'Ana M', reachNote: 'posted by hand' },
		headers: { origin: baseURL! }
	});

	expect(response.ok()).toBe(true);
	expect(stored(ana)).toMatchObject({
		displayName: 'Ana M',
		phone: '+15550100',
		reachNote: 'evenings'
	});
});

/** The offer made to somebody who joined before there were passwords, on the feed and in Settings. */
const OFFER = 'Choose a username and password to sign in on any device';

test('somebody who joined before passwords is offered to choose a username and password on the feed and in Settings, does so, and can sign in with them elsewhere', async ({
	page,
	context,
	browser
}) => {
	const mira = seedUser({ displayName: 'Mira' });
	const taken = uniqueUsername('bob');
	seedUser({ displayName: 'Bob', username: taken });
	const username = uniqueUsername('mira');
	await signIn(context, mira);

	// It does not stand in the way: the feed is all there, with the offer on top.
	await page.goto('/');
	await hydrated(page);
	await expect(page.getByRole('heading', { name: 'Hi, Mira' })).toBeVisible();
	await page.getByRole('link', { name: OFFER }).click();

	await expect(page).toHaveURL('/settings');
	const form = page.getByRole('form', { name: OFFER });
	await expect(form.getByLabel('Username')).toHaveAttribute('autocomplete', 'username');
	await expect(form.getByLabel('Password', { exact: true })).toHaveAttribute(
		'autocomplete',
		'new-password'
	);
	// No "Password" part yet: there is none to change.
	await expect(page.getByText('Change password')).toHaveCount(0);

	// A name typed in "About you" further down and not saved yet: this form's answers must not
	// write that field again.
	const name = page.getByLabel('Name', { exact: true });
	await name.fill('Mira typed');

	// A username somebody has: said under the field, and everything typed is kept.
	const send = form.getByRole('button', { name: 'Set username and password' });
	await form.getByLabel('Username').fill(taken);
	await form.getByLabel('Password', { exact: true }).fill(PASSWORD);
	await send.click();
	await expect(page.locator('#username-error')).toHaveText('That one is taken. Pick another');
	await expect(form.getByLabel('Username')).toBeFocused();
	await expect(form.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
	await expect(name).toHaveValue('Mira typed');
	expect(stored(mira).username).toBeNull();

	await form.getByLabel('Username').fill(username);
	const release = await holdPosts(page);
	await send.click();
	// While the answer is on its way: the button says it is busy without going `disabled`, so
	// focus stays on it, and nothing that was typed is touched.
	await expect(send).toHaveAttribute('aria-disabled', 'true');
	await expect(send).not.toHaveAttribute('disabled');
	await expect(send).toBeFocused();
	await expect(form.getByLabel('Username')).toHaveValue(username);
	await expect(form.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
	release();

	// Saved: the form is gone at once, and the username is shown where the password is changed.
	await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible({
		timeout: HASH_TIMEOUT
	});
	await expect(form).toHaveCount(0);
	await expect(name).toHaveValue('Mira typed');
	await expect(page.getByText(OFFER)).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeFocused();
	const shown = page.getByRole('region', { name: 'Password' }).getByLabel('Username');
	await expect(shown).toHaveValue(username);
	await expect(shown).toHaveAttribute('readonly');
	expect(stored(mira).username).toBe(username);
	// She is still signed in here, and the feed no longer offers.
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Hi, Mira' })).toBeVisible();
	await expect(page.getByText(OFFER)).toHaveCount(0);

	const other = await browser.newContext();
	const otherPage = await other.newPage();
	await otherPage.goto('/welcome');
	await hydrated(otherPage);
	await signInWith(otherPage, username, PASSWORD);
	await expect(otherPage.getByRole('heading', { name: 'Hi, Mira' })).toBeVisible();
	await other.close();
});

test('somebody who has a username and password is offered nothing, on the feed or in Settings', async ({
	page,
	context
}) => {
	const username = uniqueUsername('teo');
	const teo = seedUser({ displayName: 'Teo', username, password: FIXTURE_PASSWORD });
	await signIn(context, teo);

	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Hi, Teo' })).toBeVisible();
	await expect(page.getByText(OFFER)).toHaveCount(0);

	await page.goto('/settings');
	await expect(page.getByText(OFFER)).toHaveCount(0);
	await expect(page.getByRole('region', { name: 'Password' }).getByLabel('Username')).toHaveValue(
		username
	);
	// Nobody but the one person who may open it is told that People exists.
	await expect(page.getByRole('heading', { name: 'People' })).toHaveCount(0);
	expect(await page.content()).not.toContain('/settings/people');
});

test('changing the password keeps this browser signed in, signs the other one out, and the new password gets back in there', async ({
	page,
	context,
	browser
}) => {
	const username = uniqueUsername('ana');
	const ana = seedUser({ displayName: 'Ana', username, password: FIXTURE_PASSWORD });
	await signIn(context, ana);
	const other = await browser.newContext();
	await signIn(other, ana);
	const otherPage = await other.newPage();
	await otherPage.goto('/');
	await expect(otherPage.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
	const before = seedDb().select().from(passwords).where(eq(passwords.userId, ana.id)).get()!;

	await page.goto('/settings');
	await hydrated(page);
	const part = page.getByRole('region', { name: 'Password' });
	// Closed until asked for: the fields are not in the way of the rest of Settings.
	await expect(part.getByLabel('Current password', { exact: true })).toBeHidden();
	await part.getByText('Change password').click();
	await expect(part.getByText('Signs you out on your other devices.')).toBeVisible();
	const current = part.getByLabel('Current password', { exact: true });
	const next = part.getByLabel('New password', { exact: true });
	await expect(current).toHaveAttribute('autocomplete', 'current-password');
	await expect(next).toHaveAttribute('autocomplete', 'new-password');
	await current.fill(FIXTURE_PASSWORD);

	// A new password that breaks a rule: said under its field, with the fields still open. And
	// a name typed in "About you" and not saved is not written over by that answer.
	const name = page.getByLabel('Name', { exact: true });
	await name.fill('Ana typed');
	const send = part.getByRole('button', { name: 'Change my password' });
	await next.fill('too-shr');
	await send.click();
	await expect(page.locator('#new-password-error')).toHaveText('8 characters or more');
	await expect(next).toBeFocused();
	await expect(current).toHaveValue(FIXTURE_PASSWORD);
	await expect(name).toHaveValue('Ana typed');

	await next.fill(PASSWORD);
	const release = await holdPosts(page);
	await send.click();
	// While the answer is on its way (two hashes): the fields stay open with what was typed, and
	// the button says it is busy without going `disabled`, so focus stays on it.
	await expect(send).toHaveAttribute('aria-disabled', 'true');
	await expect(send).not.toHaveAttribute('disabled');
	await expect(send).toBeFocused();
	await expect(current).toBeVisible();
	await expect(current).toHaveValue(FIXTURE_PASSWORD);
	await expect(next).toHaveValue(PASSWORD);
	release();

	await expect(part.getByRole('status')).toHaveText('Password changed.', {
		timeout: HASH_TIMEOUT
	});
	// The fields are emptied and put away again, and focus is on what opens them.
	await expect(current).toBeHidden();
	await expect(current).toHaveValue('');
	await expect(part.locator('summary')).toBeFocused();
	await expect(name).toHaveValue('Ana typed');
	const after = seedDb().select().from(passwords).where(eq(passwords.userId, ana.id)).get()!;
	expect(after.hash).not.toBe(before.hash);
	// This browser is still Ana's; the other one is not.
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
	await otherPage.goto('/');
	await expect(otherPage).toHaveURL('/welcome');

	await hydrated(otherPage);
	await signInWith(otherPage, username, PASSWORD);
	await expect(otherPage.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
	await other.close();
});

test('with no signal, a tap on either password form keeps the page: the fields stay open with what was typed, the reason is said and focus is not lost', async ({
	page,
	context,
	browser
}) => {
	// Somebody choosing a username and password.
	const mira = seedUser({ displayName: 'Mira' });
	await signIn(context, mira);
	await page.goto('/settings');
	await hydrated(page);
	const form = page.getByRole('form', { name: OFFER });
	const set = form.getByRole('button', { name: 'Set username and password' });
	// A name typed in "About you" and not saved: on a page that was loaded as this one (not
	// arrived at from the feed), a refusal of this form must not write that field again.
	const name = page.getByLabel('Name', { exact: true });
	await name.fill('Mira typed');
	await form.getByLabel('Username').fill('mira.typed');
	await form.getByLabel('Password', { exact: true }).fill('too-shr');
	await set.click();
	await expect(page.locator('#password-error')).toHaveText('8 characters or more');
	await expect(name).toHaveValue('Mira typed');
	await form.getByLabel('Password', { exact: true }).fill(PASSWORD);

	await context.setOffline(true);
	await set.click();

	await expect(form.getByRole('status')).toHaveText(
		"You're offline, so nothing was saved. Tap again in a moment."
	);
	await expect(form.getByRole('status')).toBeVisible();
	await expect(form.getByLabel('Username')).toHaveValue('mira.typed');
	await expect(form.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
	await expect(set).toBeFocused();
	expect(stored(mira).username).toBeNull();

	// Somebody changing their password.
	const teo = seedUser({
		displayName: 'Teo',
		username: uniqueUsername('teo'),
		password: FIXTURE_PASSWORD
	});
	const other = await browser.newContext();
	await signIn(other, teo);
	const otherPage = await other.newPage();
	await otherPage.goto('/settings');
	await hydrated(otherPage);
	const part = otherPage.getByRole('region', { name: 'Password' });
	await part.getByText('Change password').click();
	const current = part.getByLabel('Current password', { exact: true });
	const next = part.getByLabel('New password', { exact: true });
	const change = part.getByRole('button', { name: 'Change my password' });
	await current.fill(FIXTURE_PASSWORD);
	await next.fill(PASSWORD);
	const before = seedDb().select().from(passwords).where(eq(passwords.userId, teo.id)).get()!;

	// Saving "About you", which is another form on the page, leaves this one as it is: open,
	// with what was typed in it.
	await otherPage.getByRole('button', { name: 'Save' }).click();
	await expect(otherPage.getByText('Saved.')).toBeVisible();
	await expect(current).toBeVisible();
	await expect(current).toHaveValue(FIXTURE_PASSWORD);
	await expect(next).toHaveValue(PASSWORD);

	await other.setOffline(true);
	await change.click();

	await expect(part.getByRole('status')).toHaveText(
		"You're offline, so your password was not changed. Tap again in a moment."
	);
	await expect(part.getByRole('status')).toBeVisible();
	await expect(current).toBeVisible();
	await expect(current).toHaveValue(FIXTURE_PASSWORD);
	await expect(next).toHaveValue(PASSWORD);
	await expect(change).toBeFocused();
	expect(seedDb().select().from(passwords).where(eq(passwords.userId, teo.id)).get()).toEqual(
		before
	);
	await other.close();
});

test('a name and a phone number typed in "About you" and not saved stay, and so does a refused number, whichever other form on the page answers: a sign-in link, a colour, a username and password, a changed password, a sign-out with no signal', async ({
	page,
	context
}) => {
	const mira = seedUser({ displayName: 'Mira' });
	const username = uniqueUsername('mira');
	await signIn(context, mira);
	// The page itself, loaded: what is drawn from the server's HTML is what used to be written over.
	await page.goto('/settings');
	await hydrated(page);
	const name = page.getByLabel('Name', { exact: true });
	const phone = page.getByLabel('Phone number');
	const kept = async (typedName: string, typedPhone: string) => {
		await expect(name).toHaveValue(typedName);
		await expect(phone).toHaveValue(typedPhone);
	};
	await name.fill('Mira typed');
	await phone.fill('+1 555 0199');

	// A sign-in link.
	await page.getByRole('button', { name: 'Make a sign-in link' }).click();
	await expect(page.getByLabel('Your sign-in link')).toHaveValue(/\/device\//);
	await kept('Mira typed', '+1 555 0199');

	// A colour.
	const blue = page.getByRole('button', { name: 'Blue', exact: true });
	await blue.click();
	await expect(blue).toHaveAttribute('aria-pressed', 'true');
	await kept('Mira typed', '+1 555 0199');

	// A username and password, refused.
	const offer = page.getByRole('form', { name: OFFER });
	const set = offer.getByRole('button', { name: 'Set username and password' });
	const newPassword = offer.getByLabel('Password', { exact: true });
	await offer.getByLabel('Username').fill(username);
	await newPassword.fill('too-shr');
	await tapAndWait(page, set);
	await expect(page.locator('#password-error')).toHaveText('8 characters or more');
	await kept('Mira typed', '+1 555 0199');

	// Saved with a number that is refused: the name is saved, the number stays as typed.
	await phone.fill('555 0100');
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Add your country code, e.g. +44')).toBeVisible();
	await kept('Mira typed', '555 0100');
	expect(stored(mira)).toMatchObject({ displayName: 'Mira typed', phone: null });
	// A name typed after that, and not saved.
	await name.fill('Mira typed again');

	// The other form is refused once more: its answer is the page's `form` now, and the refused
	// number is no longer in it. (The answer has arrived when focus is back on the field at fault.)
	await tapAndWait(page, set);
	await expect(newPassword).toBeFocused();
	await kept('Mira typed again', '555 0100');

	// And accepted: the form goes, "Password" comes.
	await newPassword.fill(PASSWORD);
	await tapAndWait(page, set);
	await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible({
		timeout: HASH_TIMEOUT
	});
	await kept('Mira typed again', '555 0100');

	// A new password, refused.
	const part = page.getByRole('region', { name: 'Password' });
	await part.getByText('Change password').click();
	await part.getByLabel('Current password', { exact: true }).fill(PASSWORD);
	await part.getByLabel('New password', { exact: true }).fill('too-shr');
	await tapAndWait(page, part.getByRole('button', { name: 'Change my password' }));
	await expect(page.locator('#new-password-error')).toHaveText('8 characters or more');
	await kept('Mira typed again', '555 0100');

	// Signing out where there is no signal: refused, and said so.
	await context.setOffline(true);
	await page.getByText('Sign out of this device').click();
	await page.getByRole('button', { name: 'Sign out', exact: true }).click();
	await expect(
		page.getByText("You're offline, so nothing was changed. Tap again in a moment.")
	).toBeVisible();
	await kept('Mira typed again', '555 0100');
	// Nothing but the one Save was saved.
	expect(stored(mira)).toMatchObject({ displayName: 'Mira typed', phone: null });
});

test('text typed after Save was tapped is not written over by the answer; the field that was sent as it stands shows what was saved', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/settings');
	await hydrated(page);
	const name = page.getByLabel('Name', { exact: true });
	const phone = page.getByLabel('Phone number');
	await name.fill('Ana M');
	await phone.fill('+1 555 0100');

	const release = await holdPosts(page);
	await page.getByRole('button', { name: 'Save' }).click();
	// The answer is on its way, and she goes on typing her name.
	await name.fill('Ana M typed');
	release();

	await expect(page.getByText('Saved.')).toBeVisible();
	// The number as it was saved; the name as she has typed it since.
	await expect(phone).toHaveValue('+15550100');
	await expect(name).toHaveValue('Ana M typed');
	expect(stored(ana)).toMatchObject({ displayName: 'Ana M', phone: '+15550100' });
});

test('what was typed and opened before the page’s scripts started is still there once they have: the name and number, "Change password" with its fields, and the sign-out warning', async ({
	page,
	context
}) => {
	const teo = seedUser({
		displayName: 'Teo',
		username: uniqueUsername('teo'),
		password: FIXTURE_PASSWORD
	});
	await signIn(context, teo);
	const start = await holdScripts(page);
	await page.goto('/settings', { waitUntil: 'domcontentloaded' });
	const name = page.getByLabel('Name', { exact: true });
	const phone = page.getByLabel('Phone number');
	const part = page.getByRole('region', { name: 'Password' });
	const current = part.getByLabel('Current password', { exact: true });
	const next = part.getByLabel('New password', { exact: true });
	const warning = page.getByText("You'll need your username and password to sign back in.");

	// The page as its HTML arrived: a slow connection, and somebody who does not wait for it.
	await name.fill('Teo typed');
	await phone.fill('+1 555 0199');
	await part.getByText('Change password').click();
	await current.fill(FIXTURE_PASSWORD);
	await next.fill(PASSWORD);
	await page.getByText('Sign out of this device').click();
	await expect(warning).toBeVisible();
	// No script has run yet: the Show control beside a password exists only once they have.
	await expect(part.getByRole('button', { name: 'Show current password' })).toHaveCount(0);

	start();
	await hydrated(page);

	await expect(name).toHaveValue('Teo typed');
	await expect(phone).toHaveValue('+1 555 0199');
	// Open, and the scripts are running: the Show control is there, inside it.
	await expect(part.getByRole('button', { name: 'Show current password' })).toBeVisible();
	await expect(current).toBeVisible();
	await expect(current).toHaveValue(FIXTURE_PASSWORD);
	await expect(next).toHaveValue(PASSWORD);
	await expect(warning).toBeVisible();

	// The scripts have what they found: Cancel shuts the warning, and it opens again.
	await page.getByRole('button', { name: 'Cancel' }).click();
	await expect(warning).toBeHidden();
	await page.getByText('Sign out of this device').click();
	await expect(warning).toBeVisible();
	// Nothing was sent.
	expect(stored(teo)).toMatchObject({ displayName: 'Teo', phone: null });
});

/** What "About you" shows and what is stored, in the same shape, for comparing the two. */
async function aboutYou(page: Page) {
	return {
		name: await page.getByLabel('Name', { exact: true }).inputValue(),
		phone: await page.getByLabel('Phone number').inputValue()
	};
}
function storedAboutYou(user: User) {
	const row = stored(user);
	return { name: row.displayName, phone: row.phone ?? '' };
}

/** Counts the posts of "About you" the page sends from now on. */
function countProfilePosts(page: Page): () => number {
	let sent = 0;
	page.on('request', (request) => {
		if (request.method() === 'POST' && request.url().includes('?/profile')) sent++;
	});
	return () => sent;
}

/**
 * Waits until the page has done with every post and refresh it started (the busy look is gone
 * from Save and nothing is on the network), so that what the fields show is what they keep.
 */
async function settled(page: Page) {
	await expect(page.getByRole('button', { name: 'Save' })).not.toHaveAttribute('aria-disabled');
	await page.waitForLoadState('networkidle');
}

test('Save tapped twice while its post is on its way sends once; the fields show what is stored, and a Save with nothing edited keeps it', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	await signIn(context, ana);
	await page.goto('/settings');
	await hydrated(page);
	const posts = countProfilePosts(page);
	await page.getByLabel('Name', { exact: true }).fill('Ana Renamed');
	await page.getByLabel('Phone number').fill('+1 555 0177');
	const save = page.getByRole('button', { name: 'Save' });

	const release = await holdPosts(page, '?/profile');
	await save.dblclick();
	await expect(save).toHaveAttribute('aria-disabled', 'true');
	release();
	await expect(page.getByText('Saved.')).toBeVisible();
	await settled(page);

	expect(posts()).toBe(1);
	expect(storedAboutYou(ana)).toEqual({ name: 'Ana Renamed', phone: '+15550177' });
	expect(await aboutYou(page)).toEqual(storedAboutYou(ana));

	// Saved again, nothing edited: what is stored stays.
	await tapAndWait(page, save);
	await settled(page);
	expect(storedAboutYou(ana)).toEqual({ name: 'Ana Renamed', phone: '+15550177' });
	expect(await aboutYou(page)).toEqual(storedAboutYou(ana));
});

test('a colour tapped while Save is on its way: the fields show what is stored, and a Save with nothing edited keeps it', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	await signIn(context, ana);
	await page.goto('/settings');
	await hydrated(page);
	await page.getByLabel('Name', { exact: true }).fill('Ana Renamed');
	await page.getByLabel('Phone number').fill('+1 555 0177');
	const save = page.getByRole('button', { name: 'Save' });
	const blue = page.getByRole('button', { name: 'Blue', exact: true });

	const release = await holdPosts(page);
	await save.click();
	await blue.click();
	release();
	await expect(blue).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByText('Saved.')).toBeVisible();
	await settled(page);

	expect(storedAboutYou(ana)).toEqual({ name: 'Ana Renamed', phone: '+15550177' });
	expect(await aboutYou(page)).toEqual(storedAboutYou(ana));

	await tapAndWait(page, save);
	await settled(page);
	expect(storedAboutYou(ana)).toEqual({ name: 'Ana Renamed', phone: '+15550177' });
	expect(await aboutYou(page)).toEqual(storedAboutYou(ana));
});

test('Save with no signal keeps the page and what was typed, and says so; with the signal back it saves', async ({
	page,
	context
}) => {
	const niko = seedUser({ displayName: 'Niko', phone: '+15550100' });
	await signIn(context, niko);
	await page.goto('/settings');
	await hydrated(page);
	const name = page.getByLabel('Name', { exact: true });
	const phone = page.getByLabel('Phone number');
	const save = page.getByRole('button', { name: 'Save' });
	await name.fill('Niko typed');
	await phone.fill('+1 555 0177');

	await context.setOffline(true);
	await save.click();

	const offline = page.getByText("You're offline, so nothing was saved. Tap again in a moment.");
	await expect(offline).toBeVisible();
	await expect(page).toHaveURL(/\/settings$/);
	await expect(page.getByRole('heading', { name: 'About you' })).toBeVisible();
	await expect(name).toHaveValue('Niko typed');
	await expect(phone).toHaveValue('+1 555 0177');
	await expect(save).toBeFocused();
	expect(storedAboutYou(niko)).toEqual({ name: 'Niko', phone: '+15550100' });

	await context.setOffline(false);
	await save.click();
	await expect(page.getByText('Saved.')).toBeVisible();
	await expect(offline).toHaveCount(0);
	await expect(phone).toHaveValue('+15550177');
	expect(storedAboutYou(niko)).toEqual({ name: 'Niko typed', phone: '+15550177' });
});

test('a name stored elsewhere shows up, when the page’s data is refreshed, in a field left alone, but never in one being typed in', async ({
	page,
	context
}) => {
	const mira = seedUser({ displayName: 'Mira', phone: '+15550100' });
	await signIn(context, mira);
	await page.goto('/settings');
	await hydrated(page);
	const name = page.getByLabel('Name', { exact: true });
	const phone = page.getByLabel('Phone number');
	const rename = (displayName: string, newPhone: string) =>
		seedDb().update(users).set({ displayName, phone: newPhone }).where(eq(users.id, mira.id)).run();
	// The number is being typed; the name is left alone.
	await phone.fill('+1 555 01');

	// Renamed on another device, then a colour picked here: its answer refreshes the page's data.
	rename('Mira Elsewhere', '+15550188');
	const blue = page.getByRole('button', { name: 'Blue', exact: true });
	await blue.click();
	await expect(blue).toHaveAttribute('aria-pressed', 'true');
	await expect(name).toHaveValue('Mira Elsewhere');
	await expect(phone).toHaveValue('+1 555 01');

	// Now the name is being typed, and it is renamed elsewhere once more.
	await name.fill('Mira typ');
	rename('Mira Moved Again', '+15550188');
	const teal = page.getByRole('button', { name: 'Teal', exact: true });
	await teal.click();
	await expect(teal).toHaveAttribute('aria-pressed', 'true');
	await expect(name).toHaveValue('Mira typ');
	await expect(phone).toHaveValue('+1 555 01');
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('saving shows what was saved, and saving again changes nothing', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings');

		await page.getByLabel('Name', { exact: true }).fill('Ana M');
		await page.getByLabel('Phone number').fill('+1 555 0100');
		await page.getByRole('button', { name: 'Save' }).click();

		await expect(page.getByText('Saved.')).toBeVisible();
		await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Ana M');
		await expect(page.getByLabel('Phone number')).toHaveValue('+15550100');

		// The fields hold the new values, so a second Save cannot put the old ones back.
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved.')).toBeVisible();
		expect(stored(ana)).toMatchObject({ displayName: 'Ana M', phone: '+15550100' });
	});

	test('a tap on a colour is answered by the page in that colour, and the next page is in it too', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings');
		const purple = page.getByRole('button', { name: 'Purple', exact: true });
		await expect(purple).toHaveAttribute('aria-pressed', 'false');

		await purple.click();

		// The answer led back to the page's own address: a reload posts nothing again.
		await expect(page).toHaveURL('/settings');
		await expect(page.getByRole('button', { name: 'Save' })).toHaveCSS(
			'background-color',
			rgb(PURPLE.light.accent)
		);
		await expect(purple).toHaveAttribute('aria-pressed', 'true');
		await expect(page.getByRole('button', { name: 'Teal', exact: true })).toHaveAttribute(
			'aria-pressed',
			'false'
		);

		await page.goto('/');
		await expect(page.getByRole('link', { name: "I'm free", exact: true })).toHaveCSS(
			'background-color',
			rgb(PURPLE.light.accent)
		);
	});

	test('a refused phone number keeps what was typed beside the saved name', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings');

		await page.getByLabel('Name', { exact: true }).fill('Ana M');
		await page.getByLabel('Phone number').fill('555 0100');
		await page.getByRole('button', { name: 'Save' }).click();

		await expect(page.getByText('Add your country code, e.g. +44')).toBeVisible();
		await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Ana M');
		await expect(page.getByLabel('Phone number')).toHaveValue('555 0100');
		expect(stored(ana)).toMatchObject({ displayName: 'Ana M', phone: null });
	});

	test('choosing a username and password: the page that answers already shows them saved, and the offer is gone from the feed too', async ({
		page,
		context
	}) => {
		const mira = seedUser({ displayName: 'Mira' });
		const username = uniqueUsername('mira');
		await signIn(context, mira);
		await page.goto('/');
		await page.getByRole('link', { name: OFFER }).click();
		const form = page.getByRole('form', { name: OFFER });

		// Refused first: the username comes back in its field, the password does not.
		await form.getByLabel('Username').fill(username);
		await form.getByLabel('Password', { exact: true }).fill('too-shr');
		await form.getByRole('button', { name: 'Set username and password' }).click();
		await expect(page.locator('#password-error')).toHaveText('8 characters or more');
		await expect(form.getByLabel('Username')).toHaveValue(username);
		await expect(form.getByLabel('Password', { exact: true })).toHaveValue('');
		expect(await page.content()).not.toContain('too-shr');

		await form.getByLabel('Password', { exact: true }).fill(PASSWORD);
		await tapAndWait(page, form.getByRole('button', { name: 'Set username and password' }));

		await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
		await expect(page.getByText(OFFER)).toHaveCount(0);
		await expect(page.getByRole('region', { name: 'Password' }).getByLabel('Username')).toHaveValue(
			username
		);
		expect(await page.content()).not.toContain(PASSWORD);
		expect(stored(mira).username).toBe(username);
		await page.goto('/');
		await expect(page.getByRole('heading', { name: 'Hi, Mira' })).toBeVisible();
		await expect(page.getByText(OFFER)).toHaveCount(0);
	});

	test('the form sent a second time, when a username and password were chosen meanwhile, says so and changes nothing', async ({
		page,
		context
	}) => {
		const mira = seedUser({ displayName: 'Mira' });
		const chosen = uniqueUsername('mira');
		await signIn(context, mira);
		await page.goto('/settings');
		const form = page.getByRole('form', { name: OFFER });
		await form.getByLabel('Username').fill(uniqueUsername('other'));
		await form.getByLabel('Password', { exact: true }).fill(PASSWORD);
		// Chosen in another tab while this form was open.
		seedDb().update(users).set({ username: chosen }).where(eq(users.id, mira.id)).run();

		await form.getByRole('button', { name: 'Set username and password' }).click();

		// The form is gone, so the reason is under the heading; the username is the first one.
		await expect(form).toHaveCount(0);
		await expect(
			page.getByRole('status').filter({ hasText: 'You already have a username and password' })
		).toBeVisible();
		await expect(page.getByText('Saved.')).toHaveCount(0);
		await expect(page.getByRole('region', { name: 'Password' }).getByLabel('Username')).toHaveValue(
			chosen
		);
		expect(stored(mira).username).toBe(chosen);
	});

	test('signing out warns first, then revokes the session', async ({ page, context }) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings');

		await page.getByText('Sign out of this device').click();
		await expect(
			page.getByText("Choose a username and password first, or you can't sign back in.")
		).toBeVisible();
		await page.getByRole('button', { name: 'Sign out', exact: true }).click();

		await expect(page).toHaveURL('/welcome');
		expect(
			seedDb().select().from(sessions).where(eq(sessions.userId, ana.id)).get()?.revokedAt
		).toEqual(expect.any(Number));
		await page.goto('/settings');
		await expect(page).toHaveURL('/welcome');
	});
});
