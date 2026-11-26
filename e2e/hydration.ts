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
