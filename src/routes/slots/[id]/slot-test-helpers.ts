// What the slot page's browser tests share (`slot.e2e.ts`, `group.e2e.ts`). Not a test file
// itself: Playwright does not let one test file import another.

import { expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { slots, type Slot, type User } from '#lib/server/db/schema.ts';
import { formatTime, formatTimeRange } from '#lib/time.ts';
import { hydrated } from '../../../../e2e/hydration.ts';
import { seedDb, signIn } from '../../../../e2e/seed.ts';
import { dayPhrase } from './slot-page.ts';

// The helpers that word a time expect the test's browser to be on UTC (`timezoneId: 'UTC'`).

/**
 * That hour of tomorrow's date (UTC). Slots that are still to come are seeded at fixed hours of
 * tomorrow, never some hours from now, so what the page says of them does not depend on the hour
 * the tests run at.
 */
export function tomorrowAt(hour: number): number {
	const today = new Date();
	return Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1, hour);
}

/**
 * "today", "tomorrow" or "on Friday", as the page words the slot's day. Worked out when the test
 * asks, so that a run across midnight (when "tomorrow" becomes "today") expects what the page
 * then says.
 */
function day(slot: Slot): string {
	return dayPhrase(slot.startsAt, 'UTC', Date.now());
}

/** "18:00–19:00 tomorrow" */
export function rangeAndDay(slot: Slot): string {
	return `${formatTimeRange(slot.startsAt, slot.endsAt, 'UTC')} ${day(slot)}`;
}

/** "between 18:00 and 19:00 tomorrow" */
export function betweenAndDay(slot: Slot): string {
	return `between ${formatTime(slot.startsAt, 'UTC')} and ${formatTime(slot.endsAt, 'UTC')} ${day(slot)}`;
}

/** The slot's row as the database has it now. */
export function stored(slot: Slot): Slot {
	return seedDb().select().from(slots).where(eq(slots.id, slot.id)).get()!;
}

export function title(page: Page) {
	return page.getByRole('heading', { level: 1 });
}

/**
 * Opens `path` with the page's clock stopped from before it loads: time on the page moves only
 * when the test calls `page.clock.fastForward`. So the page never refreshes by itself while the
 * test is busy, however slow the machine, and its 15-second timer starts at exactly zero.
 */
export async function openWithClockStopped(page: Page, path: string): Promise<void> {
	// The clock runs from the moment it is installed, so it is installed a minute back and then
	// stopped at this moment. Stopping it at the time it was installed with fails ("Cannot
	// fast-forward to the past") whenever a tick gets in between, as on a busy machine.
	const start = Date.now();
	await page.clock.install({ time: start - 60_000 });
	await page.clock.pauseAt(start);
	await page.goto(path);
	await hydrated(page);
}

/**
 * A second person's browser, signed in and on `path`. Close its context when done. `scripts`
 * false is a browser whose scripts never load.
 */
export async function openAs(
	browser: Browser,
	user: User,
	path: string,
	{ scripts = true }: { scripts?: boolean } = {}
): Promise<Page> {
	const context = await browser.newContext({ timezoneId: 'UTC', javaScriptEnabled: scripts });
	await signIn(context, user);
	const page = await context.newPage();
	await page.goto(path);
	return page;
}

/**
 * Posts one of the page's form actions with no page and no button, as a second tap or a script
 * would, and says where the action sends the sender next. (A form post that does not ask for
 * HTML gets the action's redirect as JSON.) `form` are the fields to post, none by default.
 */
export async function postAction(
	request: APIRequestContext,
	path: string,
	origin: string,
	form: Record<string, string> = {}
): Promise<string | undefined> {
	const response = await request.post(path, { form, headers: { origin } });
	expect(response.status()).toBe(200);
	const result = (await response.json()) as { type: string; location?: string };
	return result.type === 'redirect' ? result.location : undefined;
}

/** What sticks out past the right edge of the screen, if anything. */
export function overflowing(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const sticking = [...document.querySelectorAll('main *')]
			.filter((element) => element.getBoundingClientRect().right > window.innerWidth + 0.5)
			.map((element) => `${element.tagName.toLowerCase()}: ${element.textContent?.trim()}`);
		if (document.documentElement.scrollWidth > window.innerWidth) sticking.push('the page scrolls');
		return sticking;
	});
}
