import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { createPasswordReset } from '#lib/server/accounts/index.ts';
import { passwordResets, sessions, users, type User } from '#lib/server/db/schema.ts';
import {
	HASH_TIMEOUT,
	holdPosts,
	PASSWORD,
	signInWith,
	tapAndWait,
	uniqueUsername
} from '../../../../e2e/accounts.ts';
import { hydrated } from '../../../../e2e/hydration.ts';
import {
	befriend,
	FIXTURE_PASSWORD,
	FIXTURE_PASSWORD_HASH,
	seedDb,
	seedUser,
	signIn
} from '../../../../e2e/seed.ts';

// Reset links: the People page, where the one person who may makes them, and `/reset/<token>`,
// where they are used.
//
// See THE HASHING AND WRONG-TRY BUDGET in e2e/accounts.ts: this file types ONE wrong password
// (an old one, after a reset).

const USED_UP = "This link can't be used any more";
const NOT_THERE = "There's nothing at this address";

/** A name no other test's person has: the People page lists everyone in the one database. */
function someone(name: string): string {
	return `${name} ${randomBytes(4).toString('hex')}`;
}

/** The one person who may open People. Like the site's first, they may have no username yet. */
function seedOwner(input: Parameters<typeof seedUser>[0] = {}): User {
	return seedUser({ displayName: someone('Ana'), ...input, isAdmin: true });
}

/** A reset link's token for `person`, made as the People page makes one. */
function linkFor(owner: User, person: User): string {
	const made = createPasswordReset(seedDb(), owner.id, person.id, Date.now());
	if (!made.ok) throw new Error(made.error.message);
	return made.value.token;
}

function resetsOf(person: User) {
	return seedDb().select().from(passwordResets).where(eq(passwordResets.userId, person.id)).all();
}

function stored(person: User): User {
	return seedDb().select().from(users).where(eq(users.id, person.id)).get()!;
}

function row(page: Page, person: User) {
	return page.getByRole('listitem').filter({ hasText: person.displayName });
}

test('the owner, who has no username yet, makes a reset link for somebody who has none either; opened in another browser it asks for a username and a password, and signs that browser in', async ({
	page,
	context,
	browser
}) => {
	const owner = seedOwner();
	// Not the owner's friend: reset links are for everybody.
	const teo = seedUser({ displayName: someone('Teo') });
	const username = uniqueUsername('teo');
	await signIn(context, owner);
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.goto('/settings');
	await hydrated(page);

	await page.getByRole('link', { name: 'Reset a password' }).click();
	await expect(page).toHaveURL('/settings/people');
	await expect(page.getByRole('heading', { name: 'People', level: 1 })).toBeVisible();
	// The words "owner" and "admin" are on no screen.
	await expect(page.getByText(/\b(owner|admin)/i)).toHaveCount(0);
	const teosRow = row(page, teo);
	// The month is three letters or four ("Sept"), as this server's `Intl` writes it.
	await expect(teosRow).toContainText(/no username yet · joined \d{1,2} \w{3,4} \d{4}/);
	// One tap, no confirm.
	const create = teosRow.getByRole('button', { name: 'Create a reset link' });
	const release = await holdPosts(page);
	await create.click();
	// While the answer is on its way the button says it is busy without going `disabled`, so
	// focus stays on it, in Teo's row of a list of everyone.
	await expect(create).toHaveAttribute('aria-disabled', 'true');
	await expect(create).not.toHaveAttribute('disabled');
	await expect(create).toBeFocused();
	release();

	// The link is not printed: the button copies it, with a sentence for the chat it goes into.
	// Focus is on that button: it is what the tap was for.
	await expect(teosRow.getByRole('button', { name: 'Copy link' })).toBeFocused();
	await teosRow.getByRole('button', { name: 'Copy link' }).click();
	await expect(teosRow.getByRole('button', { name: 'Copied' })).toBeVisible();
	const copied = await page.evaluate(() => navigator.clipboard.readText());
	expect(copied).toMatch(
		/^Choose a new Catchup password here\. Works once, until \w+day, \d\d:\d\d\. http:\/\/localhost:4173\/reset\/[\w-]{43}$/
	);
	const link = copied.slice(copied.indexOf('http'));
	const token = link.split('/reset/')[1];
	await expect(page.getByText(token)).toHaveCount(0);
	expect(page.url()).not.toContain(token);
	// Shown once: loading the page again does not bring it back.
	await page.reload();
	await expect(row(page, teo).getByRole('button', { name: 'Copy link' })).toHaveCount(0);
	expect(await page.content()).not.toContain(token);

	// Teo's phone: signed in nowhere.
	const phone = await browser.newContext();
	const phonePage = await phone.newPage();
	const response = await phonePage.goto(link);
	await hydrated(phonePage);
	expect(response?.headers()['cache-control']).toBe('no-store');
	expect(response?.headers()['referrer-policy']).toBe('no-referrer');
	// Whose link it is: on the page, and in nothing a chat app's preview reads.
	await expect(phonePage.getByRole('heading', { level: 1 })).toHaveText(
		`New password for ${teo.displayName}`
	);
	await expect(phonePage).toHaveTitle('New password · Catchup');
	const source = await phonePage.content();
	expect(source.slice(0, source.indexOf('</head>'))).not.toContain(teo.displayName);
	// Opening it used nothing up and signed nobody in.
	expect(resetsOf(teo)).toMatchObject([{ usedAt: null }]);
	expect(stored(teo).username).toBeNull();

	// He has no username: he chooses one with the password.
	const usernameField = phonePage.getByLabel('Username');
	await expect(usernameField).not.toHaveAttribute('readonly');
	await expect(usernameField).toHaveAttribute('autocomplete', 'username');
	await expect(phonePage.getByLabel('New password', { exact: true })).toHaveAttribute(
		'autocomplete',
		'new-password'
	);
	await expect(phonePage.getByText('Signs you out on your other devices.')).toBeVisible();
	await usernameField.fill(username);
	await phonePage.getByLabel('New password', { exact: true }).fill(PASSWORD);
	await tapAndWait(phonePage, phonePage.getByRole('button', { name: 'Save' }));

	await expect(phonePage).toHaveURL('/');
	await expect(phonePage.getByRole('heading', { name: `Hi, ${teo.displayName}` })).toBeVisible();
	expect(stored(teo).username).toBe(username);
	expect(resetsOf(teo)).toMatchObject([{ usedAt: expect.any(Number) }]);

	// His own used link, opened again where he is signed in: it worked, and that is all.
	await phonePage.goto(link);
	await expect(phonePage.getByRole('heading', { level: 1 })).toHaveText(
		"Already used: you're signed in"
	);
	await phonePage.getByRole('link', { name: 'Go to the feed' }).click();
	await expect(phonePage).toHaveURL('/');

	// Anybody else who opens it learns nothing: not whose it was, not that it was used.
	const stranger = await browser.newContext();
	const strangerPage = await stranger.newPage();
	await strangerPage.goto(link);
	await expect(strangerPage.getByRole('heading', { level: 1 })).toHaveText(USED_UP);
	await expect(
		strangerPage.getByText('Ask the friend who invited you to get you a new one.')
	).toBeVisible();
	expect(await strangerPage.content()).not.toContain(teo.displayName);
	await expect(strangerPage.getByLabel('New password', { exact: true })).toHaveCount(0);
	// The People page now shows what he chose.
	await page.reload();
	await expect(row(page, teo)).toContainText(username);
	await phone.close();
	await stranger.close();
});

test('a reset link for somebody with a username keeps the username, signs their other devices out, leaves the browser that used it signed in, and the old password stops working', async ({
	page,
	context,
	browser
}) => {
	const owner = seedOwner();
	const username = uniqueUsername('bob');
	const bob = seedUser({ displayName: 'Bob', username, password: FIXTURE_PASSWORD });
	// Bob is signed in on this browser already, and on his phone.
	await signIn(context, bob);
	const phone = await browser.newContext();
	await signIn(phone, bob);
	const token = linkFor(owner, bob);

	await page.goto(`/reset/${token}`);
	await hydrated(page);

	await expect(page.getByRole('heading', { level: 1 })).toHaveText('New password for Bob');
	// His username cannot be changed here: it is shown so that the phone saves the right pair.
	const usernameField = page.getByLabel('Username');
	await expect(usernameField).toHaveValue(username);
	await expect(usernameField).toHaveAttribute('readonly');
	await expect(usernameField).toHaveAttribute('autocomplete', 'username');
	// It is his own browser: nobody else is signed out by this.
	await expect(page.getByText(/out of this browser/)).toHaveCount(0);

	// A password that breaks a rule is said under the field, and the link is not used up by it.
	await page.getByLabel('New password', { exact: true }).fill('too-shr');
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.locator('#password-error')).toHaveText('8 characters or more');
	await expect(page.getByLabel('New password', { exact: true })).toBeFocused();
	expect(resetsOf(bob)).toMatchObject([{ usedAt: null }]);

	await page.getByLabel('New password', { exact: true }).fill(PASSWORD);
	const release = await holdPosts(page);
	const save = page.getByRole('button', { name: 'Save' });
	await save.click();
	// While the answer is on its way: the button says it is busy without going `disabled`, so
	// focus stays on it, and what was typed stays.
	await expect(save).toHaveAttribute('aria-disabled', 'true');
	await expect(save).not.toHaveAttribute('disabled');
	await expect(save).toBeFocused();
	await expect(usernameField).toHaveValue(username);
	await expect(page.getByLabel('New password', { exact: true })).toHaveValue(PASSWORD);
	release();

	// Still signed in here, though every session he had was ended: this is a new one.
	await expect(page).toHaveURL('/', { timeout: HASH_TIMEOUT });
	await expect(page.getByRole('heading', { name: 'Hi, Bob' })).toBeVisible();
	const all = seedDb().select().from(sessions).where(eq(sessions.userId, bob.id)).all();
	expect(all.filter((session) => session.revokedAt === null)).toHaveLength(1);
	expect(all.filter((session) => session.revokedAt !== null)).toHaveLength(2);
	expect(stored(bob).username).toBe(username);

	// His phone was signed out. The old password no longer gets in; the new one does.
	const phonePage = await phone.newPage();
	await phonePage.goto('/');
	await expect(phonePage).toHaveURL('/welcome');
	await hydrated(phonePage);
	// THE one wrong password this file types (see the top of the file).
	await signInWith(phonePage, username, FIXTURE_PASSWORD);
	await expect(phonePage.locator('#sign-in-refusal')).toHaveText('Wrong username or password');
	await signInWith(phonePage, username, PASSWORD);
	await expect(phonePage.getByRole('heading', { name: 'Hi, Bob' })).toBeVisible();
	await phone.close();
});

test('with no signal, a tap on People or on the reset page keeps the page: what was typed stays, the reason is said and focus is not lost', async ({
	page,
	context,
	browser
}) => {
	const owner = seedOwner();
	const teo = seedUser({ displayName: someone('Teo') });
	await signIn(context, owner);
	await page.goto('/settings/people');
	await hydrated(page);
	const create = row(page, teo).getByRole('button', { name: 'Create a reset link' });

	await context.setOffline(true);
	await create.click();

	const said = page
		.getByRole('status')
		.filter({ hasText: "You're offline, so no link was made. Tap again in a moment." });
	await expect(said).toBeVisible();
	await expect(create).toBeFocused();
	await expect(row(page, teo).getByRole('button', { name: 'Copy link' })).toHaveCount(0);
	expect(resetsOf(teo)).toEqual([]);

	// Teo's phone, on the link, in a place with no signal.
	const username = uniqueUsername('teo');
	const phone = await browser.newContext();
	const phonePage = await phone.newPage();
	await phonePage.goto(`/reset/${linkFor(owner, teo)}`);
	await hydrated(phonePage);
	const save = phonePage.getByRole('button', { name: 'Save' });
	await phonePage.getByLabel('Username').fill(username);
	await phonePage.getByLabel('New password', { exact: true }).fill(PASSWORD);

	await phone.setOffline(true);
	await save.click();

	await expect(phonePage.getByRole('status')).toHaveText(
		"You're offline, so the password was not changed. Tap again in a moment."
	);
	await expect(phonePage.getByRole('status')).toBeVisible();
	await expect(phonePage.getByLabel('Username')).toHaveValue(username);
	await expect(phonePage.getByLabel('New password', { exact: true })).toHaveValue(PASSWORD);
	await expect(save).toBeFocused();
	// The link is still his to use.
	expect(resetsOf(teo)).toMatchObject([{ usedAt: null }]);
	expect(stored(teo).username).toBeNull();
	await phone.close();
});

test('reset links made in one visit each stay in their own row: a link for a second person leaves the first person’s "Copy link", and a new link for the same person takes the place of their earlier one', async ({
	page,
	context
}) => {
	const owner = seedOwner();
	const teo = seedUser({ displayName: someone('Teo') });
	const mira = seedUser({ displayName: someone('Mira') });
	await signIn(context, owner);
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	// The page itself, loaded.
	await page.goto('/settings/people');
	await hydrated(page);
	const copyOf = (person: User) => row(page, person).getByRole('button', { name: 'Copy link' });
	const createFor = (person: User) =>
		row(page, person).getByRole('button', { name: 'Create a reset link' });
	/** Taps a row's "Copy link" and gives the token of the link that landed on the clipboard. */
	const copiedTokenOf = async (person: User) => {
		await copyOf(person).click();
		await expect(row(page, person).getByRole('button', { name: 'Copied' })).toBeVisible();
		const copied = await page.evaluate(() => navigator.clipboard.readText());
		expect(copied).toMatch(/ http:\/\/localhost:4173\/reset\/[\w-]{43}$/);
		return copied.split('/reset/')[1];
	};

	await createFor(teo).click();
	await expect(copyOf(teo)).toBeFocused();
	const first = await copiedTokenOf(teo);

	// A link for somebody else: Teo's is still there to copy, and is still his.
	await createFor(mira).click();
	await expect(copyOf(mira)).toBeFocused();
	await expect(copyOf(teo)).toBeVisible();
	const mirasToken = await copiedTokenOf(mira);
	expect(mirasToken).not.toBe(first);
	expect(await copiedTokenOf(teo)).toBe(first);

	// A new link for Teo: one button in his row, which copies the new link. Mira's is as it was.
	await createFor(teo).click();
	await expect(copyOf(teo)).toBeFocused();
	await expect(row(page, teo).getByRole('button')).toHaveCount(2);
	const second = await copiedTokenOf(teo);
	expect(second).not.toBe(first);
	expect(await copiedTokenOf(mira)).toBe(mirasToken);

	// Copied, never printed, and gone with the visit.
	const source = await page.content();
	for (const token of [first, second, mirasToken]) expect(source).not.toContain(token);
	await page.reload();
	await expect(copyOf(teo)).toHaveCount(0);
	await expect(copyOf(mira)).toHaveCount(0);
});

test('a reset link opened where somebody else is signed in says who would be signed out', async ({
	page,
	context
}) => {
	const owner = seedOwner({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob', username: uniqueUsername('bob') });
	await signIn(context, owner);

	await page.goto(`/reset/${linkFor(owner, bob)}`);

	await expect(page.getByRole('heading', { level: 1 })).toHaveText('New password for Bob');
	await expect(page.getByText('Saving signs Ana out of this browser.')).toBeVisible();
	// A look only.
	expect(resetsOf(bob)).toMatchObject([{ usedAt: null }]);
});

test('People is not there for anybody else: not in Settings, not at its address, not to a post', async ({
	page,
	context,
	browser,
	baseURL
}) => {
	const owner = seedOwner();
	const bob = seedUser({ displayName: someone('Bob'), username: uniqueUsername('bob') });
	const teo = seedUser({ displayName: someone('Teo') });
	befriend(owner, bob);
	await signIn(context, bob);

	await page.goto('/settings');
	await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Reset a password' })).toHaveCount(0);

	// The page an address nobody has gives, word for word.
	const missing = await page.goto('/no-such-page');
	const nothing = await page.getByRole('main').innerText();
	const response = await page.goto('/settings/people');
	expect(response?.status()).toBe(404);
	expect(missing?.status()).toBe(404);
	await expect(page.getByRole('heading', { name: NOT_THERE })).toBeVisible();
	expect(await page.getByRole('main').innerText()).toBe(nothing);
	const source = await page.content();
	for (const absent of [teo.displayName, owner.displayName, teo.id]) {
		expect(source, absent).not.toContain(absent);
	}

	// Nor does a post made by hand make him a link, for somebody else or for himself.
	for (const userId of [teo.id, bob.id]) {
		const posted = await page.request.post('/settings/people?/reset', {
			form: { userId },
			headers: { origin: baseURL! }
		});
		expect(posted.status(), userId).toBe(404);
		expect(await posted.text(), userId).not.toContain('/reset/');
	}
	expect(resetsOf(teo)).toEqual([]);
	expect(resetsOf(bob)).toEqual([]);

	// Signed out, it is the sign-in screen, as for every page that needs a person.
	const signedOut = await browser.newContext();
	const signedOutPage = await signedOut.newPage();
	await signedOutPage.goto('/settings/people');
	await expect(signedOutPage).toHaveURL('/welcome');
	await signedOut.close();
});

test('no page holds a password hash, and the reset page does not hold its own token', async ({
	page,
	context,
	browser
}) => {
	// Everybody on these pages has the hash the fixtures store, so one string covers them all.
	const owner = seedOwner({ username: uniqueUsername('ana'), password: FIXTURE_PASSWORD });
	const mirasUsername = uniqueUsername('mira');
	const mira = seedUser({
		displayName: someone('Mira'),
		username: mirasUsername,
		password: FIXTURE_PASSWORD
	});
	befriend(owner, mira);
	await signIn(context, owner);
	// Long and distinctive: the whole stored value, and the part of it that is the hash itself.
	const secrets = [FIXTURE_PASSWORD_HASH, FIXTURE_PASSWORD_HASH.split('$').at(-1)!, 'scrypt$'];

	const seen: string[] = [];
	for (const path of ['/', '/friends', '/settings', '/settings/people']) {
		await page.goto(path);
		await hydrated(page);
		const source = await page.content();
		for (const secret of secrets) expect(source, `${path}: ${secret}`).not.toContain(secret);
		seen.push(source);
	}
	// The pages were the real ones: her username is on Friends and on People.
	expect(seen[1]).toContain(mirasUsername);
	expect(seen[3]).toContain(mirasUsername);

	// A reset link made through the page: the answer holds the link and nothing of the hash.
	await row(page, mira).getByRole('button', { name: 'Create a reset link' }).click();
	await expect(row(page, mira).getByRole('button', { name: 'Copy link' })).toBeVisible();
	const withLink = await page.content();
	for (const secret of secrets) expect(withLink, secret).not.toContain(secret);

	const token = linkFor(owner, mira);
	const signedOut = await browser.newContext();
	const signedOutPage = await signedOut.newPage();
	for (const path of ['/welcome', `/reset/${token}`]) {
		await signedOutPage.goto(path);
		await hydrated(signedOutPage);
		const source = await signedOutPage.content();
		for (const secret of secrets) expect(source, `${path}: ${secret}`).not.toContain(secret);
		// The address is the only place the token is.
		expect(source, path).not.toContain(token);
	}
	await expect(signedOutPage.getByLabel('Username')).toHaveValue(mirasUsername);
	await signedOut.close();
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('the page that answers "Create a reset link" has the button to copy it in that person’s row, and in no other', async ({
		page,
		context
	}) => {
		const owner = seedOwner();
		const teo = seedUser({ displayName: someone('Teo') });
		const mira = seedUser({ displayName: someone('Mira') });
		await signIn(context, owner);
		await page.goto('/settings/people');

		await row(page, teo).getByRole('button', { name: 'Create a reset link' }).click();

		await expect(row(page, teo).getByRole('button', { name: 'Copy link' })).toBeVisible();
		await expect(row(page, mira).getByRole('button', { name: 'Copy link' })).toHaveCount(0);
		expect(resetsOf(teo)).toMatchObject([{ usedAt: null }]);
		expect(resetsOf(mira)).toEqual([]);
	});
});
