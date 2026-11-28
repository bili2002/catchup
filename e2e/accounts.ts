// Usernames and passwords in the Playwright tests.
//
//   import { fillJoinForm, PASSWORD, signInWith, tapAndWait } from '<relative path>/e2e/accounts.ts';
//
// THE HASHING AND WRONG-TRY BUDGET. A join, a sign-in, a changed password and a redeemed reset
// link each cost the server about half a second of hashing, two at a time: keep them few. Wrong
// sign-ins are counted per username (5 in 10 minutes, 30 a day) and per address (20 in 10
// minutes), in the memory of the one server every test talks to, from one address. A run types
// 2 wrong passwords today (`welcome/sign-in.e2e.ts` one, `settings/people/people.e2e.ts` one old
// password after a reset), each against a username of its own.
// Before adding another, count; never browser-test a limit (the unit tests are
// `verify-sign-in.spec.ts` and `welcome.spec.ts`), and do not use `--repeat-each` on those tests.
//
// THE SIGN-UP BUDGET. The sign-up page (`/join`) takes 3 sign-ups per address an hour and 20 from
// everyone a day (`signUp`), counted in the same memory and from the same one address. A run signs
// up 2 people today, both in `src/routes/join/sign-up.e2e.ts`; a post refused at the bot check
// (no scripts) counts nothing. A third would leave no room; never browser-test the limit (the unit
// tests are `friends/sign-up.spec.ts` and `routes/join/sign-up.spec.ts`), and do not use
// `--repeat-each` on that file. A person a test needs is seeded, or made with `signUp` itself from
// the test process (its own memory), as `share.e2e.ts` does.
//
// THE "TAKEN" BUDGET. An invite link answers "That one is taken" 5 times an hour per address and
// 10 times a day per link (`joinByInvite`); joins with a free username count nothing. A run is
// told "taken" once today (`src/routes/join/join.e2e.ts`). Never browser-test the limit (the unit
// tests are `friends/invites.spec.ts` and `routes/join/join.spec.ts`).

import { randomBytes } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';

/** A password for people who join or choose one in a test. Not `FIXTURE_PASSWORD`. */
export const PASSWORD = 'tomato soup 42';

/**
 * `base` with a random ending, e.g. `mira.3fa91c0b`: one database serves every test, and a
 * username is one person's for ever. Keep `base` to 11 characters or fewer (the limit is 20).
 */
export function uniqueUsername(base: string): string {
	return `${base}.${randomBytes(4).toString('hex')}`;
}

/**
 * Fills the join form (or any form with the same three fields) and returns the username used.
 * The caller taps Join.
 */
export async function fillJoinForm(
	page: Page,
	name: string,
	username = uniqueUsername(
		name
			.toLowerCase()
			.replace(/[^a-z]/g, '')
			.slice(0, 11) || 'someone'
	)
): Promise<string> {
	await page.getByLabel('Your name').fill(name);
	await page.getByLabel('Username').fill(username);
	// Exact: the Show control beside the field is labelled "Show password".
	await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
	return username;
}

/**
 * How long a test waits for an answer that cost the server a password hash or two: about half a
 * second each on a calm machine, but behind a gate that hashes two at a time, beside every other
 * test, on a box that may be busy. The default 5 s has been seen to run out.
 */
export const HASH_TIMEOUT = 15_000;

/**
 * Taps `button` and waits (up to `HASH_TIMEOUT`) for the answer to the form post it makes, so
 * that the expectations after it start from an answered post. Use it for every tap that makes
 * the server hash: Join, Sign in, saving or changing a password. With or without scripts.
 */
export async function tapAndWait(page: Page, button: Locator): Promise<void> {
	const answered = page.waitForResponse((response) => response.request().method() === 'POST', {
		timeout: HASH_TIMEOUT
	});
	await button.click();
	await answered;
}

/**
 * Holds back every form post the page makes from now on, until the function this returns is
 * called: for looking at a page while its post is on its way. (A route handler, not a sleep: the
 * post is not sent on until the test has looked.) Wait for what follows the release with
 * `HASH_TIMEOUT` when the post makes the server hash. With `action` (`'?/code'`), only the
 * posts to that action are held: call it once per action to let two forms' answers through in
 * an order of the test's choosing.
 */
export async function holdPosts(page: Page, action = '?/'): Promise<() => void> {
	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route(
		(url) => url.search.startsWith(action),
		async (route) => {
			await held;
			await route.continue();
		}
	);
	return release;
}

/** Fills the sign-in form on `/welcome` and sends it. */
export async function signInWith(page: Page, username: string, password: string): Promise<void> {
	await page.getByLabel('Username').fill(username);
	await page.getByLabel('Password', { exact: true }).fill(password);
	await tapAndWait(page, page.getByRole('button', { name: 'Sign in', exact: true }));
}
