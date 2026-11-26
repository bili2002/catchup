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

// THE BAD-LINK BUDGET. Every browser test in a run talks to one server from one address, and that
// server refuses an address after 10 invite links that lead nowhere in 10 minutes (see
// `lookUpInvite`); from then on a dead link shows the 429 page instead of "no longer valid", which
// looks like a flaky test. A run spends 3 today: `join.e2e.ts` opens an unknown link and posts to
// it, `friends.e2e.ts` opens a replaced link. A browser whose zone is not UTC spends one more per
// first visit, because the layout reloads the page's data once it knows the zone. Before adding a
// test that opens a dead invite link, count; prefer a unit test on `lookUpInvite`, and do not use
// `--repeat-each` on those tests.
