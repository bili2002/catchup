// Usernames and passwords in the Playwright tests.
//
//   import { fillJoinForm, PASSWORD, signInWith, uniqueUsername } from '<relative path>/e2e/accounts.ts';
//
// THE HASHING AND WRONG-TRY BUDGET. A join, a sign-in, a changed password and a redeemed reset
// link each cost the server about half a second of hashing, two at a time: keep them few. Wrong
// sign-ins are counted per username (5 in 10 minutes, 30 a day) and per address (20 in 10
// minutes), in the memory of the one server every test talks to, from one address. A run types
// 3 wrong passwords today (`welcome/sign-in.e2e.ts` one, `settings/people/people.e2e.ts` and
// `settings/settings.e2e.ts` one old password each), every one against a username of its own.
// Before adding another, count; never browser-test a limit (the unit tests are
// `verify-sign-in.spec.ts` and `welcome.spec.ts`), and do not use `--repeat-each` on those tests.

import { randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';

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

/** Fills the sign-in form on `/welcome` and sends it. */
export async function signInWith(page: Page, username: string, password: string): Promise<void> {
	await page.getByLabel('Username').fill(username);
	await page.getByLabel('Password', { exact: true }).fill(password);
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}
