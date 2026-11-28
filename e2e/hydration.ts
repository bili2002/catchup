import { expect, type Page } from '@playwright/test';
import { TZ_COOKIE } from '#lib/time.ts';

/**
 * Waits until the page's scripts have taken over, so a click on something that only works with
 * them (the share button) is not lost and a field is not filled before the app starts.
 *
 * The signal is the `tz` cookie, which the layout writes when it starts. A test's browser context
 * begins without it, so call this after the FIRST `page.goto` in a test; after a later full page
 * load the cookie is already there and this returns at once.
 */
export async function hydrated(page: Page): Promise<void> {
	await expect
		.poll(async () => (await page.context().cookies()).some((cookie) => cookie.name === TZ_COOKIE))
		.toBe(true);
}

/**
 * Holds back the page's scripts from now on, until the function this returns is called: for
 * using a page as its HTML arrived, before the app has started (a slow connection). Call it
 * before `page.goto`, and give that `{ waitUntil: 'domcontentloaded' }`: a page whose scripts
 * have not arrived never counts as loaded. After the release, `hydrated` waits for the app.
 * (A route handler, not a sleep: no script is let through until the test has typed and tapped.)
 */
export async function holdScripts(page: Page): Promise<() => void> {
	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/_app/**/*.js', async (route) => {
		await held;
		await route.continue();
	});
	return release;
}

// THE BAD-LINK BUDGET. Every browser test in a run talks to one server from one address, and that
// server refuses an address after 10 invite links that lead nowhere in 10 minutes (see
// `lookUpInvite`); from then on a dead link shows the 429 page instead of "no longer valid", which
// looks like a flaky test. A run spends 3 today: `join.e2e.ts` opens an unknown link and posts to
// it, `friends.e2e.ts` opens a replaced link. A browser whose zone is not UTC spends one more per
// first visit, because the layout reloads the page's data once it knows the zone. Before adding a
// test that opens a dead invite link, count; prefer a unit test on `lookUpInvite`, and do not use
// `--repeat-each` on those tests.
