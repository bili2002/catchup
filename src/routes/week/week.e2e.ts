import {
	expect,
	test,
	type Browser,
	type CDPSession,
	type Locator,
	type Page
} from '@playwright/test';
import { eq } from 'drizzle-orm';
import { slots, type Slot, type User } from '#lib/server/db/schema.ts';
import { dayOptions, stepLabel } from '#lib/presets.ts';
import {
	datePartsInZone,
	dayLabel,
	dayOffset,
	formatTimeRange,
	zonedTimeToUtc
} from '#lib/time.ts';
import { tapHours } from '#lib/week-layout.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { befriend, seedDb, seedSlot, seedUser, signIn } from '../../../e2e/seed.ts';

// Where a block is drawn, and in which day, is unit-tested in week-layout.spec.ts. These tests
// are about the screen: that the right slots reach it and nothing else of them, that its links
// lead where they say, and that it fits a phone.
//
// Days and times on the page are in the browser's zone: pin it, so they can be worked out here.
test.use({ timezoneId: 'UTC' });

const NOBODY = "Nobody's free this week yet";
const NO_FRIENDS = "Only friends see each other's times";

/**
 * That hour of the UTC date `days` after today's. Tomorrow at a fixed hour is in tomorrow's
 * column whenever the tests run; a time counted in hours from now is not.
 */
function dayAt(days: number, hour: number, minute = 0): number {
	const today = new Date();
	return Date.UTC(
		today.getUTCFullYear(),
		today.getUTCMonth(),
		today.getUTCDate() + days,
		hour,
		minute
	);
}

/**
 * How the week screen heads the day of `ms` right now: "Today", "Tomorrow", then "Sat 28". Worked
 * out when it is needed, not when the slot was seeded: midnight may pass in between.
 */
function heading(ms: number): string {
	const offset = dayOffset(ms, 'UTC', Date.now());
	if (offset === 0) return 'Today';
	if (offset === 1) return 'Tomorrow';
	const date = new Date(ms);
	const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
	return `${weekday.format(date)} ${date.getUTCDate()}`;
}

/** The column of the day `ms` falls on. */
function dayOf(page: Page, ms: number): Locator {
	return page.getByRole('region', { name: heading(ms), exact: true });
}

/** The name a screen reader gives the slot's block: "Bob, 18:00–19:00, open". */
function blockName(who: string, slot: Slot, state: string): string {
	return `${who}, ${formatTimeRange(slot.startsAt, slot.endsAt, 'UTC')}, ${state}`;
}

function block(page: Page, who: string, slot: Slot, state: string): Locator {
	return page.getByRole('link', { name: blockName(who, slot, state), exact: true });
}

/** The day field's value for the day of `ms`: "2026-11-28". */
function dateOf(ms: number): string {
	return new Date(ms).toISOString().slice(0, 10);
}

/**
 * A day's "+", or every day's: "Add a time, Tomorrow". Not the hours of its column, which are
 * named with their time as well ("Add a time, Tomorrow 18:00").
 */
const PLUS = /^Add a time, [^:]*$/;

/** A tappable hour of a day's column, by the day's heading as it is on the page. */
function hourOf(page: Page, day: string, time: string): Locator {
	return page
		.getByRole('region', { name: day, exact: true })
		.getByRole('link', { name: `Add a time, ${day} ${time}`, exact: true });
}

/** The day and start an hour's link leads to: `/new?day=2026-11-28&start=18:00`. */
async function leadsTo(link: Locator): Promise<{ day: string; start: string }> {
	const found = /\/new\?day=(\d{4}-\d{2}-\d{2})&start=(\d\d:\d\d)$/.exec(
		(await link.getAttribute('href')) ?? ''
	);
	expect(found).not.toBeNull();
	return { day: found![1], start: found![2] };
}

function slotsOf(user: User): Slot[] {
	return seedDb().select().from(slots).where(eq(slots.ownerId, user.id)).all();
}

/**
 * Waits until the page has started and has had a frame to settle. The week opens at the present
 * hour when that is on the grid, so where the page is scrolled to depends on the time of day
 * until this has passed.
 */
async function started(page: Page): Promise<void> {
	await hydrated(page);
	await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
}

/** As `started`, and then back at the top: for a test that measures from there. */
async function startedAtTheTop(page: Page): Promise<void> {
	await started(page);
	await page.evaluate(() => window.scrollTo(0, 0));
}

/** The post screen as it is when opened for a day: the custom row alone. */
async function expectNoPresets(page: Page): Promise<void> {
	await expect(page.getByRole('heading', { level: 1 })).toHaveText("I'm free");
	await expect(page.getByRole('button', { name: /^(Now|Tonight) · / })).toHaveCount(0);
	await expect(page.getByRole('heading', { level: 2 })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Post' })).toBeVisible();
}

/**
 * Opens `path` with the page's clock stopped from before it loads: time on the page moves only
 * when the test calls `page.clock.fastForward`, so its 30-second timer starts at exactly zero.
 */
async function openWithClockStopped(page: Page, path: string): Promise<void> {
	// The clock runs from the moment it is installed, so it is installed a minute back and then
	// stopped at this moment. Stopping it at the time it was installed with fails ("Cannot
	// fast-forward to the past") whenever a tick gets in between, as on a busy machine.
	const start = Date.now();
	await page.clock.install({ time: start - 60_000 });
	await page.clock.pauseAt(start);
	await page.goto(path);
	await hydrated(page);
}

test("a friend's slot is in its day's column and opens its page; nothing else about it reaches the screen", async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	const claimer = seedUser({ displayName: 'Mirabella-who-claimed-it' });
	const stranger = seedUser({ displayName: 'Nikodemus-the-unconnected' });
	befriend(ana, bob);
	befriend(ana, claimer);
	const bobs = seedSlot(bob, {
		startsAt: dayAt(1, 18),
		note: 'a-note-the-week-must-not-carry'
	});
	const mine = seedSlot(ana, { startsAt: dayAt(1, 20), claimedBy: claimer.id });
	const later = seedSlot(bob, { startsAt: dayAt(3, 9), endsAt: dayAt(3, 9, 30) });
	seedSlot(stranger, { startsAt: dayAt(1, 15) });
	// Over an hour ago, earlier today or late yesterday: gone from every screen.
	seedSlot(bob, { startsAt: Date.now() - 3 * 60 * 60 * 1000 });
	await signIn(context, ana);

	await page.goto('/week');

	await expect(page.getByRole('heading', { level: 1 })).toHaveText('This week');
	const nav = page.getByRole('navigation', { name: 'Main' });
	await expect(nav.getByRole('link', { name: 'Week' })).toHaveAttribute('aria-current', 'page');
	await expect(nav.getByRole('link', { name: 'Feed' })).not.toHaveAttribute('aria-current');
	await expect(page.getByRole('heading', { level: 2 })).toHaveCount(7);
	await expect(page.getByText(NOBODY)).toHaveCount(0);

	// Each in the column of its day, and nowhere else.
	const blocks = dayOf(page, bobs.startsAt).locator('a[href*="/slots/"]');
	await expect(blocks).toHaveText(['Bob 18:00–19:00', 'You 20:00–21:00']);
	await expect(blocks.first()).toHaveAccessibleName(blockName('Bob', bobs, 'open'));
	await expect(blocks.last()).toHaveAccessibleName(blockName('You', mine, 'call agreed'));
	await expect(block(page, 'Bob', bobs, 'open')).toHaveCount(1);
	await expect(
		dayOf(page, later.startsAt).getByRole('link', { name: blockName('Bob', later, 'open') })
	).toBeVisible();
	// Three slots: the stranger's and the ended one are not drawn.
	await expect(page.locator('a[href*="/slots/"]')).toHaveCount(3);

	// The page's data is in its source: the note, who claimed, and the stranger are not.
	const source = await page.content();
	expect(source).toContain(bobs.id);
	expect(source).not.toContain('a-note-the-week-must-not-carry');
	expect(source).not.toContain('Mirabella-who-claimed-it');
	expect(source).not.toContain('Nikodemus-the-unconnected');

	await block(page, 'Bob', bobs, 'open').click();

	await expect(page).toHaveURL(`/slots/${bobs.id}`);
	await expect(page.getByText('a-note-the-week-must-not-carry', { exact: true })).toBeVisible();
});

test('a call the viewer may join names both its people and is drawn as open; one they joined, as agreed', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	const mira = seedUser({ displayName: 'Mira' });
	const joiner = seedUser({ displayName: 'Teodora-who-joined-it' });
	for (const friend of [bob, mira, joiner]) befriend(ana, friend);
	for (const friend of [mira, joiner]) befriend(bob, friend);
	befriend(mira, joiner);
	// Two calls between Ana and Bob, both opened to their mutual friends: Mira is in the second.
	const toJoin = seedSlot(ana, {
		startsAt: dayAt(1, 18),
		claimedBy: bob.id,
		joiners: [joiner.id]
	});
	const joined = seedSlot(ana, { startsAt: dayAt(1, 20), claimedBy: bob.id, joiners: [mira.id] });
	await signIn(context, mira);

	await page.goto('/week');

	const blocks = dayOf(page, toJoin.startsAt).locator('a[href*="/slots/"]');
	await expect(blocks).toHaveText(['Ana & Bob 18:00–19:00', 'Ana 20:00–21:00']);
	await expect(blocks.first()).toHaveAccessibleName(blockName('Ana & Bob', toJoin, 'open to join'));
	await expect(blocks.last()).toHaveAccessibleName(blockName('Ana', joined, 'call agreed'));
	// Drawn as a friend's open slot is, and as a call the viewer holds is.
	await expect(blocks.first()).toContainClass('joinable');
	await expect(blocks.last()).toContainClass('call');
	const accentSoft = await page.evaluate(() =>
		getComputedStyle(document.querySelector('.app')!).getPropertyValue('--color-accent-soft')
	);
	expect(accentSoft).not.toBe('');
	await expect(blocks.first()).toHaveCSS(
		'background-color',
		await page.evaluate(() => {
			const probe = document.querySelector('.app')!.appendChild(document.createElement('i'));
			probe.style.backgroundColor = 'var(--color-accent-soft)';
			const colour = getComputedStyle(probe).backgroundColor;
			probe.remove();
			return colour;
		})
	);
	// Who joined a call is for its page: the week carries the two names and no other.
	expect(await page.content()).not.toContain('Teodora-who-joined-it');

	await blocks.first().click();

	await expect(page).toHaveURL(`/slots/${toJoin.id}`);
	await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
});

test('the "+" on tomorrow opens the post screen with tomorrow picked', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	befriend(ana, seedUser({ displayName: 'Bob' }));
	await signIn(context, ana);
	await page.goto('/week');
	await hydrated(page);

	const add = page
		.getByRole('region', { name: 'Tomorrow', exact: true })
		.getByRole('link', { name: 'Add a time, Tomorrow', exact: true });
	const day = /\/new\?day=(\d{4}-\d{2}-\d{2})$/.exec((await add.getAttribute('href')) ?? '')?.[1];
	expect(day).toBeTruthy();
	await add.click();

	await expect(page).toHaveURL(`/new?day=${day}`);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText("I'm free");
	const field = page.getByLabel('Day');
	await expect(field).toHaveValue(day!);
	// "Tomorrow", unless midnight has passed since the week was drawn.
	const label = dayLabel(Date.parse(`${day}T12:00:00Z`), 'UTC', Date.now());
	await expect(field.locator('option:checked')).toHaveText(
		label.charAt(0).toUpperCase() + label.slice(1)
	);
});

test('an empty week still shows its seven days, and says so kindly', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	befriend(ana, seedUser({ displayName: 'Bob' }));
	await signIn(context, ana);
	const offeredBefore = dayOptions(Date.now(), 'UTC').length;

	await page.goto('/week');

	await expect(page.getByText(NOBODY)).toBeVisible();
	await expect(page.getByText(NO_FRIENDS)).toHaveCount(0);
	await expect(page.getByRole('main').getByRole('link', { name: "I'm free" })).toHaveAttribute(
		'href',
		/^\.?\/new$/
	);
	const days = page.getByRole('heading', { level: 2 });
	await expect(days).toHaveCount(7);
	await expect(days.first()).toHaveText('Today');
	await expect(days.nth(1)).toHaveText('Tomorrow');
	// A "+" for every day the post screen offers. The six after today always; today's too, until
	// late in the evening (23:46), when today has no start time left.
	await expect(page.getByRole('link', { name: /^Add a time, (?!Today)[^:]*$/ })).toHaveCount(6);
	const offered = [offeredBefore, dayOptions(Date.now(), 'UTC').length];
	expect(offered).toContain(await page.getByRole('link', { name: PLUS }).count());
	await expect(page.locator('a[href*="/slots/"]')).toHaveCount(0);
	// The hours of an empty week.
	await expect(page.getByText('08:00', { exact: true })).toBeVisible();
	await expect(page.getByText('23:00', { exact: true })).toBeAttached();
});

test('every hour the post screen offers is a link in its day, in a list of its own and out of the Tab order', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	befriend(ana, seedUser({ displayName: 'Bob' }));
	await signIn(context, ana);
	/** How many hours of today can be tapped at `now`: none that have passed. */
	const leftToday = (now: number) => {
		const [first] = dayOptions(now, 'UTC');
		return first.label === 'Today' ? tapHours(8, 23, first.firstStart).length : 0;
	};
	const before = leftToday(Date.now());

	await page.goto('/week');

	// Tomorrow: the fifteen hours of the grid, 08:00 to 22:00, each named with its day and time.
	const tomorrow = page.getByRole('region', { name: 'Tomorrow', exact: true });
	const hours = tomorrow.getByRole('list', { name: 'Add a time, Tomorrow, by hour' });
	await expect(hours.getByRole('link')).toHaveCount(15);
	await expect(hours.getByRole('link').first()).toHaveAccessibleName('Add a time, Tomorrow 08:00');
	await expect(hours.getByRole('link').last()).toHaveAccessibleName('Add a time, Tomorrow 22:00');
	const link = hourOf(page, 'Tomorrow', '18:00');
	expect(await leadsTo(link)).toMatchObject({ start: '18:00' });
	// After the day's own "+", which stays the one link the Tab key stops at.
	await expect(tomorrow.getByRole('link').first()).toHaveAccessibleName('Add a time, Tomorrow');
	for (const hour of await hours.getByRole('link').all()) {
		await expect(hour).toHaveAttribute('tabindex', '-1');
	}

	// Each list keeps inside its day's column, down to the end of the grid and no further.
	for (const day of await page.getByRole('region').all()) {
		const list = day.getByRole('list', { name: /^Add a time, .*, by hour$/ });
		if ((await list.count()) === 0) continue;
		const [inner, outer] = await Promise.all([boxOf(list), boxOf(day)]);
		expect(inner.x).toBeGreaterThanOrEqual(outer.x);
		expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
		expect(inner.y + inner.height).toBeCloseTo(outer.y + outer.height, 0);
		expect(inner.height).toBe(60 * (await list.getByRole('link').count()));
	}

	// The same on the five days after. Today has only the hours that have not passed.
	const all = page.getByRole('link', { name: /^Add a time, .*\d\d:\d\d$/ });
	const today = page.getByRole('link', { name: /^Add a time, Today \d\d:\d\d$/ });
	const counted = await today.count();
	expect([before, leftToday(Date.now())]).toContain(counted);
	await expect(all).toHaveCount(6 * 15 + counted);
});

test('someone with no friends yet is told how to start, above their own slots', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const mine = seedSlot(ana, { startsAt: dayAt(1, 18) });
	await signIn(context, ana);

	await page.goto('/week');

	await expect(page.getByText(NO_FRIENDS)).toBeVisible();
	await expect(page.getByText('so start by sending a friend your link.')).toBeVisible();
	await expect(page.getByRole('link', { name: 'Share your link', exact: true })).toHaveAttribute(
		'href',
		/^\.?\/friends$/
	);
	await expect(page.getByText(NOBODY)).toHaveCount(0);
	await expect(page.getByRole('heading', { level: 2 })).toHaveCount(7);
	await expect(
		dayOf(page, mine.startsAt).locator('a[href*="/slots/"]').last()
	).toHaveAccessibleName(blockName('You', mine, 'open'));
});

test('a new slot appears within 30 seconds, without reloading', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	await signIn(context, ana);
	await openWithClockStopped(page, '/week');
	await expect(page.getByText(NOBODY)).toBeVisible();
	let loads = 0;
	page.on('load', () => loads++);
	const requests: string[] = [];
	page.on('request', (request) => requests.push(new URL(request.url()).pathname));

	const slot = seedSlot(bob, { startsAt: dayAt(1, 18) });
	// Not yet: the page asks every 30 seconds, not more often.
	await page.clock.fastForward(29_999);
	expect(requests).toEqual([]);
	await expect(page.locator('a[href*="/slots/"]')).toHaveCount(0);

	await page.clock.fastForward(1);

	await expect(block(page, 'Bob', slot, 'open')).toBeVisible();
	await expect(page.getByText(NOBODY)).toHaveCount(0);
	expect(loads).toBe(0);
});

type Box = { x: number; y: number; width: number; height: number };

async function boxOf(locator: Locator): Promise<Box> {
	const box = await locator.boundingBox();
	expect(box).not.toBeNull();
	return box!;
}

function overlap(a: Box, b: Box): boolean {
	return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * The floating "I'm free" button lies over the grid while the page scrolls under it. With the
 * page scrolled to its end it must cover none of the days, or the last hours could not be read.
 */
async function expectFreeButtonClearAtPageEnd(page: Page): Promise<void> {
	expect(
		await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight)
	).toBe(true);
	await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
	const free = await boxOf(page.getByRole('link', { name: "I'm free", exact: true }));
	for (const day of await page.getByRole('region').all()) {
		expect(overlap(await boxOf(day), free)).toBe(false);
	}
}

test.describe('on a 375 px phone', () => {
	test.use({ viewport: { width: 375, height: 740 } });

	test('three days and a sliver of the fourth; every block is a thumb wide and tall; a crowd becomes "+N more"', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const [bob, mira, niko, teo] = ['Bob', 'Mira', 'Niko', 'Teo'].map((displayName) => {
			const friend = seedUser({ displayName });
			befriend(ana, friend);
			return friend;
		});
		// Ten minutes: far shorter than a thumb at a pixel a minute.
		const short = seedSlot(bob, { startsAt: dayAt(1, 10), endsAt: dayAt(1, 10, 10) });
		// Two at once.
		const left = seedSlot(bob, { startsAt: dayAt(1, 13) });
		const right = seedSlot(mira, { startsAt: dayAt(1, 13, 30) });
		// Three at once. Which of them is drawn is not asserted: their starts are equal.
		for (const friend of [bob, mira, niko]) seedSlot(friend, { startsAt: dayAt(1, 18) });
		seedSlot(teo, { startsAt: dayAt(2, 12) });
		await signIn(context, ana);

		await page.goto('/week');
		await started(page);

		// Three whole days and part of the fourth.
		const days = page.getByRole('region');
		await expect(days).toHaveCount(7);
		const [first, , third, fourth] = await Promise.all(
			[0, 1, 2, 3].map((at) => boxOf(days.nth(at)))
		);
		expect(first.x).toBeGreaterThan(40);
		expect(third.x + third.width).toBeLessThanOrEqual(375);
		expect(fourth.x).toBeLessThan(375 - 16);
		expect(fourth.x + fourth.width).toBeGreaterThan(375);
		// The days scroll inside the grid: the page itself does not scroll sideways.
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			375
		);

		// Every link in the grid is at least 44 px each way, in text of the smallest regular size:
		// the day's "+", its five blocks, and the fifteen hours behind them.
		const column = dayOf(page, short.startsAt);
		const links = column.getByRole('link');
		await expect(links).toHaveCount(6 + 15);
		for (const link of await links.all()) {
			const box = await boxOf(link);
			expect(box.width).toBeGreaterThanOrEqual(44);
			expect(box.height).toBeGreaterThanOrEqual(44);
			const fontSize = await link.evaluate((element) =>
				parseFloat(getComputedStyle(element).fontSize)
			);
			expect(fontSize).toBeGreaterThanOrEqual(14);
		}
		// The ten-minute slot is drawn at the smallest size, not at ten pixels.
		expect((await boxOf(block(page, 'Bob', short, 'open'))).height).toBeLessThan(46);

		// Two at once sit side by side, inside their day.
		const [leftBox, rightBox, columnBox] = await Promise.all([
			boxOf(block(page, 'Bob', left, 'open')),
			boxOf(block(page, 'Mira', right, 'open')),
			boxOf(column)
		]);
		expect(overlap(leftBox, rightBox)).toBe(false);
		expect(leftBox.x + leftBox.width).toBeLessThanOrEqual(rightBox.x);
		expect(leftBox.x).toBeGreaterThanOrEqual(columnBox.x);
		expect(rightBox.x + rightBox.width).toBeLessThanOrEqual(columnBox.x + columnBox.width);

		// Three at once: one is drawn, and the rest are a link to the feed, which lists them all.
		const more = column.getByRole('link', { name: '2 more, see the feed' });
		await expect(more).toHaveText('+2 more');
		await expect(more).toHaveAttribute('href', /^\.?\/$/);
		await expect(column.locator('a[href*="/slots/"]')).toHaveCount(4);
		await more.click();
		await expect(page).toHaveURL('/');
		await expect(page.getByRole('article')).toHaveCount(7);
	});

	test('a day reached with the keyboard is brought wholly into view, sideways only', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		befriend(ana, seedUser({ displayName: 'Bob' }));
		await signIn(context, ana);
		await page.goto('/week');
		await startedAtTheTop(page);
		// The "+" of each day after today (today's is not there late in the evening). The hours
		// under each are not stops for the Tab key: it goes from one day's "+" to the next.
		const add = (day: number) =>
			page.getByRole('region').nth(day).getByRole('link', { name: PLUS });
		const scrolledDown = () => page.evaluate(() => window.scrollY);

		// The fourth day is a sliver at the right edge.
		await expect(add(3)).not.toBeInViewport({ ratio: 0.5 });
		await add(2).focus();
		await page.keyboard.press('Tab');
		await expect(add(3)).toBeFocused();
		await expect(add(3)).toBeInViewport({ ratio: 1 });
		const fourth = await boxOf(page.getByRole('region').nth(3));
		expect(fourth.x + fourth.width).toBeLessThanOrEqual(375);

		await page.keyboard.press('Tab');
		await expect(add(4)).toBeFocused();
		await expect(add(4)).toBeInViewport({ ratio: 1 });

		// Backwards, to a day that has slid under the hour labels: out from under them.
		const hours = await boxOf(page.getByText('08:00', { exact: true }));
		for (const day of [3, 2, 1]) {
			await page.keyboard.press('Shift+Tab');
			await expect(add(day)).toBeFocused();
		}
		await expect
			.poll(async () => (await boxOf(add(1))).x)
			.toBeGreaterThanOrEqual(hours.x + hours.width);
		await expect(add(1)).toBeInViewport({ ratio: 1 });
		expect(await scrolledDown()).toBe(0);
	});

	for (const colorScheme of ['light', 'dark'] as const) {
		test(`the bar's four items and the "I'm free" button keep clear of each other and take their taps above the grid (${colorScheme})`, async ({
			page,
			context
		}) => {
			await page.emulateMedia({ colorScheme });
			const ana = seedUser({ displayName: 'Ana' });
			const bob = seedUser({ displayName: 'Bob' });
			befriend(ana, bob);
			// Twelve hours of blocks down tomorrow's column, so one lies under the bar.
			seedSlot(bob, { startsAt: dayAt(1, 8), endsAt: dayAt(1, 14) });
			seedSlot(bob, { startsAt: dayAt(1, 14), endsAt: dayAt(1, 20) });
			await signIn(context, ana);
			await page.goto('/week');
			await startedAtTheTop(page);

			const nav = page.getByRole('navigation', { name: 'Main' });
			const items = nav.getByRole('link');
			await expect(items).toHaveText(['Feed', 'Week', 'Friends', 'Settings']);
			const free = page.getByRole('link', { name: "I'm free", exact: true });
			const boxes = await Promise.all((await items.all()).map(boxOf));
			const freeBox = await boxOf(free);
			for (const [at, box] of boxes.entries()) {
				expect(box.width).toBeGreaterThanOrEqual(44);
				expect(box.height).toBeGreaterThanOrEqual(44);
				expect(overlap(box, freeBox)).toBe(false);
				for (const other of boxes.slice(at + 1)) expect(overlap(box, other)).toBe(false);
			}
			// No label is cut short.
			for (const item of await items.all()) {
				expect(await item.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
					true
				);
			}
			expect(freeBox.x + freeBox.width).toBeLessThanOrEqual(375);

			// What is under each of them: itself on top, and (under at least one) a block of the grid
			// and an hour that could be tapped.
			const stacks = await Promise.all(
				[...(await items.all()), free].map((link) =>
					link.evaluate((element) => {
						const { x, y, width, height } = element.getBoundingClientRect();
						const under = document.elementsFromPoint(x + width / 2, y + height / 2);
						return {
							onTop: under[0] === element || element.contains(under[0]),
							overBlock: under.some((found) => found.matches('a[href*="/slots/"]')),
							overHour: under.some((found) => found.matches('a[href*="start="]'))
						};
					})
				)
			);
			expect(stacks.every((stack) => stack.onTop)).toBe(true);
			expect(stacks.some((stack) => stack.overBlock)).toBe(true);
			expect(stacks.some((stack) => stack.overHour)).toBe(true);

			await expectFreeButtonClearAtPageEnd(page);

			await nav.getByRole('link', { name: 'Friends' }).click();
			await expect(page).toHaveURL('/friends');
		});
	}
});

test.describe('on a wide screen', () => {
	test.use({ viewport: { width: 1280, height: 800 } });

	test('all seven days show at once, with nothing to scroll sideways, and the "I\'m free" button clear of them at the end of the page', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		// Morning and evening, so the grid is taller than the screen.
		seedSlot(bob, { startsAt: dayAt(6, 8) });
		const last = seedSlot(bob, { startsAt: dayAt(6, 20) });
		await signIn(context, ana);

		await page.goto('/week');
		await started(page);

		const days = page.getByRole('region');
		await expect(days).toHaveCount(7);
		const width = await page.evaluate(() => document.documentElement.clientWidth);
		for (const day of await days.all()) {
			const box = await boxOf(day);
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(width);
			// No narrower than a day on a phone.
			expect(box.width).toBeGreaterThanOrEqual(100);
		}
		await expect(block(page, 'Bob', last, 'open')).toBeAttached();
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			width
		);

		await expectFreeButtonClearAtPageEnd(page);
	});

	// 896 px is 56rem, where the grid first leaves the page column: the tightest fit beside the tabs.
	for (const width of [1280, 896]) {
		test(`at ${width} px the "I'm free" button sits in the bar beside the tabs and covers no day, wherever the page is scrolled`, async ({
			page,
			context
		}) => {
			await page.setViewportSize({ width, height: 800 });
			const ana = seedUser({ displayName: 'Ana' });
			const bob = seedUser({ displayName: 'Bob' });
			befriend(ana, bob);
			// Morning and evening, so the grid is taller than the screen.
			seedSlot(bob, { startsAt: dayAt(6, 8) });
			seedSlot(bob, { startsAt: dayAt(6, 20) });
			await signIn(context, ana);
			await page.goto('/week');
			await started(page);

			const free = page.getByRole('link', { name: "I'm free", exact: true });
			const nav = page.getByRole('navigation', { name: 'Main' });
			/** The bar at the bottom of the screen: the tabs' own box is only its middle. */
			const bar = nav.locator('xpath=..');
			const days = page.getByRole('region');
			await expect(days).toHaveCount(7);
			const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
			expect(pageHeight).toBeGreaterThan(800);

			// In line with the grid: the button ends where the last day does. The layout and the
			// week screen each work that edge out; this is what holds the two together.
			const lastDay = await boxOf(days.last());
			const resting = await boxOf(free);
			expect(resting.x + resting.width).toBeCloseTo(lastDay.x + lastDay.width, 0);

			for (let top = 0; top < pageHeight; top += 100) {
				await page.evaluate((y) => window.scrollTo(0, y), top);
				const freeBox = await boxOf(free);
				const barBox = await boxOf(bar);
				// The bar runs the width of the screen along its bottom, and the button is inside it.
				expect(barBox.width).toBeGreaterThanOrEqual(width - 20);
				expect(barBox.y + barBox.height).toBeCloseTo(800, 0);
				expect(freeBox.x).toBeGreaterThanOrEqual(barBox.x);
				expect(freeBox.y).toBeGreaterThanOrEqual(barBox.y);
				expect(freeBox.x + freeBox.width).toBeLessThanOrEqual(barBox.x + barBox.width);
				expect(freeBox.y + freeBox.height).toBeLessThanOrEqual(barBox.y + barBox.height);
				expect(freeBox.height).toBeGreaterThanOrEqual(44);
				for (const tab of await nav.getByRole('link').all()) {
					expect(overlap(await boxOf(tab), freeBox)).toBe(false);
				}
				// So it lies on no part of a day that shows above the bar.
				for (const day of await days.all()) {
					const box = await boxOf(day);
					const showing = { ...box, height: Math.min(box.y + box.height, barBox.y) - box.y };
					if (showing.height > 0) expect(overlap(showing, freeBox), `at ${top}`).toBe(false);
				}
				// And it is the thing a tap there lands on.
				expect(
					await free.evaluate((link) => {
						const { x, y, width, height } = link.getBoundingClientRect();
						return link.contains(document.elementFromPoint(x + width / 2, y + height / 2));
					}),
					`at ${top}`
				).toBe(true);
			}

			// On the other pages it floats above the bar as before, over the page column.
			await page.goto('/');
			const freeBox = await boxOf(free);
			const barBox = await boxOf(bar);
			expect(freeBox.y + freeBox.height).toBeLessThan(barBox.y);
			expect(freeBox.x + freeBox.width).toBeLessThanOrEqual(width / 2 + 256);
		});
	}
});

type Point = { x: number; y: number };

/**
 * A point of a link, `down` of the way from its top edge, once the link is in the middle of the
 * screen: clear of the bar and of the "I'm free" button, wherever the page opened.
 */
async function pointOn(link: Locator, down = 0.5): Promise<Point> {
	await link.evaluate((element) => element.scrollIntoView({ block: 'center' }));
	const box = await boxOf(link);
	return { x: box.x + box.width / 2, y: box.y + box.height * down };
}

/**
 * A finger put down at `from`, dragged to `to` and lifted, as the browser itself gets it from a
 * touch screen: it decides what the gesture was. (Playwright's own touch screen only taps.)
 */
async function swipe(touch: CDPSession, from: Point, to: Point): Promise<void> {
	const steps = 10;
	await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
	for (let step = 1; step <= steps; step++) {
		const at = {
			x: from.x + ((to.x - from.x) * step) / steps,
			y: from.y + ((to.y - from.y) * step) / steps
		};
		await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at] });
	}
	await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/**
 * Does `gesture` and waits for the scrolling it sets off to end, snapping and coasting included:
 * of the element `selector` names, or of the page. False if nothing had scrolled after 3 seconds.
 * (A finger put down while something is still coasting can be taken for more of the same.)
 */
async function scrolled(
	page: Page,
	selector: string | null,
	gesture: () => Promise<void>
): Promise<boolean> {
	const ended = page.evaluate(
		(selector) =>
			new Promise<boolean>((done) => {
				const target = selector ? document.querySelector(selector)! : document;
				target.addEventListener('scrollend', () => done(true), { once: true });
				setTimeout(() => done(false), 3000);
			}),
		selector
	);
	await gesture();
	return ended;
}

test.describe('on a 375 px phone with a touch screen', () => {
	test.use({ viewport: { width: 375, height: 740 }, hasTouch: true });

	test('a tap on an empty time tomorrow opens the post screen on that day and quarter-hour, for one hour, without the "Now" buttons; Post makes that slot', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		befriend(ana, seedUser({ displayName: 'Bob' }));
		await signIn(context, ana);
		await page.goto('/week');
		await started(page);

		const link = hourOf(page, 'Tomorrow', '18:00');
		const { day } = await leadsTo(link);
		// A little past the middle of the hour: 18:36, which is the quarter that began at 18:30.
		const at = await pointOn(link, 0.6);
		await page.touchscreen.tap(at.x, at.y);

		await expect(page).toHaveURL(`/new?day=${day}&start=18:30`);
		await expectNoPresets(page);
		await expect(page.getByLabel('Day')).toHaveValue(day);
		await expect(page.getByLabel('Start')).toHaveValue('18:30');
		await expect(page.getByRole('radio', { name: '1 hour', exact: true })).toBeChecked();
		await expect(page.getByLabel('Note')).toHaveValue('');

		await page.getByRole('button', { name: 'Post' }).click();

		await expect(page).toHaveURL(/\/slots\/[\w-]+\?posted=1$/);
		const startsAt = Date.parse(`${day}T18:30:00Z`);
		expect(slotsOf(ana)).toMatchObject([
			{ startsAt, endsAt: startsAt + 60 * 60 * 1000, note: null, status: 'open' }
		]);
	});

	// One page each: a finger put down just after another scroll has ended is not always taken
	// for a new one.
	for (const way of ['sideways, sliding the days along', 'down, moving the page'] as const) {
		test(`a finger dragged ${way}, from an empty time opens nothing; a tap on the same time does`, async ({
			page,
			context
		}) => {
			const ana = seedUser({ displayName: 'Ana' });
			befriend(ana, seedUser({ displayName: 'Bob' }));
			await signIn(context, ana);
			await page.goto('/week');
			await started(page);
			// Every click the page gets, whatever it lands on, and every page it goes to.
			await page.evaluate(() => {
				document.documentElement.dataset.clicks = '0';
				addEventListener(
					'click',
					() => {
						const seen = document.documentElement.dataset;
						seen.clicks = String(Number(seen.clicks) + 1);
					},
					true
				);
			});
			const clicks = () => page.evaluate(() => Number(document.documentElement.dataset.clicks));
			let navigations = 0;
			page.on('framenavigated', () => navigations++);
			const touch = await context.newCDPSession(page);
			const link = hourOf(page, 'Tomorrow', '16:00');
			const { day } = await leadsTo(link);
			const days = () => page.locator('.scroller').evaluate((grid) => grid.scrollLeft);
			const down = () => page.evaluate(() => window.scrollY);

			const from = await pointOn(link);
			const before = { days: await days(), down: await down() };
			expect(before.days).toBe(0);
			expect(before.down).toBeGreaterThan(150);
			// The finger really was on the grid, and the browser took it for a scroll: the days
			// slide along (and snap), or the page moves under the finger.
			if (way.startsWith('sideways')) {
				const slid = await scrolled(page, '.scroller', () =>
					swipe(touch, from, { x: from.x - 180, y: from.y })
				);
				expect(slid).toBe(true);
				expect(await days()).toBeGreaterThan(0);
				expect(await down()).toBe(before.down);
			} else {
				const moved = await scrolled(page, null, () =>
					swipe(touch, from, { x: from.x, y: from.y + 150 })
				);
				expect(moved).toBe(true);
				expect(await down()).toBeLessThan(before.down);
				expect(await days()).toBe(0);
			}
			expect(await clicks()).toBe(0);
			expect(navigations).toBe(0);
			await expect(page).toHaveURL('/week');

			// A finger on the same hour without moving is a tap. (A little past the middle of the
			// hour, clear of the line between two quarters.)
			await page.locator('.scroller').evaluate((grid) => (grid.scrollLeft = 0));
			await expect.poll(days).toBe(0);
			const at = await pointOn(link, 0.6);
			await page.touchscreen.tap(at.x, at.y);

			await expect(page).toHaveURL(`/new?day=${day}&start=16:30`);
		});
	}

	test('a block and "+N more" lie over the hours and keep their taps', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const [bob, mira, niko] = ['Bob', 'Mira', 'Niko'].map((displayName) => {
			const friend = seedUser({ displayName });
			befriend(ana, friend);
			return friend;
		});
		const alone = seedSlot(bob, { startsAt: dayAt(1, 10) });
		// Three at once: one is drawn, the rest are "+2 more".
		for (const friend of [bob, mira, niko]) seedSlot(friend, { startsAt: dayAt(1, 14) });
		await signIn(context, ana);
		await page.goto('/week');
		await started(page);

		const column = dayOf(page, alone.startsAt);
		const mine = block(page, 'Bob', alone, 'open');
		const more = column.getByRole('link', { name: '2 more, see the feed' });
		for (const link of [mine, more]) {
			const at = await pointOn(link);
			const under = await page.evaluate(
				({ x, y }) =>
					document
						.elementsFromPoint(x, y)
						.map((found) => found.closest('a')?.getAttribute('href') ?? ''),
				at
			);
			// The link itself is what a tap there lands on, and an hour is behind it.
			expect(under[0]).toBe(await link.getAttribute('href'));
			expect(under.some((href) => href.includes('start='))).toBe(true);
		}

		const at = await pointOn(mine);
		await page.touchscreen.tap(at.x, at.y);

		await expect(page).toHaveURL(`/slots/${alone.id}`);
	});
});

test.describe('with a mouse or the keyboard', () => {
	test.use({ viewport: { width: 1280, height: 800 } });

	test('pressing an empty time shows a faint band from the quarter-hour pressed; letting go opens the post screen on it', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		befriend(ana, seedUser({ displayName: 'Bob' }));
		await signIn(context, ana);
		await page.goto('/week');
		await started(page);

		const link = hourOf(page, 'Tomorrow', '12:00');
		const { day } = await leadsTo(link);
		const band = () =>
			link.evaluate((element) => {
				const drawn = getComputedStyle(element, '::after');
				return {
					shown: drawn.content !== 'none',
					// How far down the hour it starts: 0.75 is a quarter to the next.
					from: parseFloat(drawn.top) / element.getBoundingClientRect().height,
					colour: drawn.backgroundColor
				};
			});
		expect((await band()).shown).toBe(false);

		// Nine tenths of the way down the hour: 12:54, in the quarter that began at 12:45.
		const at = await pointOn(link, 0.9);
		await page.mouse.move(at.x, at.y);
		await page.mouse.down();

		const pressed = await band();
		expect(pressed.shown).toBe(true);
		expect(pressed.from).toBeCloseTo(0.75, 2);
		// As faint as an open slot's block: the accent's soft colour.
		expect(pressed.colour).toBe(
			await page.evaluate(() => {
				const probe = document.querySelector('.app')!.appendChild(document.createElement('i'));
				probe.style.backgroundColor = 'var(--color-accent-soft)';
				const colour = getComputedStyle(probe).backgroundColor;
				probe.remove();
				return colour;
			})
		);

		await page.mouse.up();

		await expect(page).toHaveURL(`/new?day=${day}&start=12:45`);
		await expectNoPresets(page);
		await expect(page.getByLabel('Start')).toHaveValue('12:45');
	});

	test('an hour opened without a pointer (the keyboard, a screen reader) starts on the hour its name says', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		befriend(ana, seedUser({ displayName: 'Bob' }));
		await signIn(context, ana);
		await page.goto('/week');
		await started(page);

		const link = hourOf(page, 'Tomorrow', '18:00');
		const { day } = await leadsTo(link);
		await link.focus();
		await page.keyboard.press('Enter');

		await expect(page).toHaveURL(`/new?day=${day}&start=18:00`);
		await expect(page.getByLabel('Start')).toHaveValue('18:00');
	});
});

test.describe('a click on an hour that did not come from a pointer at a point of it', () => {
	test.use({ viewport: { width: 1280, height: 800 } });

	// As a screen reader's click arrives (no `detail`), and as TalkBack's does (a button held).
	for (const click of [
		{ detail: 0, buttons: 0 },
		{ detail: 1, buttons: 1 }
	]) {
		test(`with detail ${click.detail} and buttons ${click.buttons}, nine tenths down the hour, starts on the hour the link names`, async ({
			page,
			context
		}) => {
			const ana = seedUser({ displayName: 'Ana' });
			befriend(ana, seedUser({ displayName: 'Bob' }));
			await signIn(context, ana);
			await page.goto('/week');
			await started(page);

			const link = hourOf(page, 'Tomorrow', '18:00');
			const { day } = await leadsTo(link);
			await link.evaluate((element, init) => {
				const box = element.getBoundingClientRect();
				element.dispatchEvent(
					new MouseEvent('click', {
						bubbles: true,
						cancelable: true,
						view: window,
						clientX: box.left + box.width / 2,
						clientY: box.top + box.height * 0.9,
						...init
					})
				);
			}, click);

			await expect(page).toHaveURL(`/new?day=${day}&start=18:00`);
			await expect(page.getByLabel('Start')).toHaveValue('18:00');
		});
	}

	test('with Ctrl held, opens the hour the link names in a new tab and leaves the week where it is', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		befriend(ana, seedUser({ displayName: 'Bob' }));
		await signIn(context, ana);
		await page.goto('/week');
		await started(page);

		const link = hourOf(page, 'Tomorrow', '18:00');
		const { day } = await leadsTo(link);
		await pointOn(link);
		const box = await boxOf(link);
		const [tab] = await Promise.all([
			context.waitForEvent('page'),
			link.click({
				modifiers: ['Control'],
				position: { x: box.width / 2, y: box.height * 0.9 }
			})
		]);

		await expect(tab).toHaveURL(`/new?day=${day}&start=18:00`);
		await expect(page).toHaveURL('/week');
	});
});

/**
 * A zone in which it is `hour` o'clock and some minutes right now. The server draws the "now"
 * line by its own clock in the viewer's zone, so the way to have the line at a known hour is to
 * be somewhere it is that hour. (If the hour turns while the test runs, it is the next one.)
 */
function zoneWhereItIs(hour: number): string {
	// From twelve hours behind UTC to eleven ahead.
	const ahead = ((hour - new Date().getUTCHours() + 36) % 24) - 12;
	// By the names' own rule, "Etc/GMT-3" is three hours AHEAD of UTC.
	return ahead === 0 ? 'UTC' : `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
}

test.describe('where the week opens, on a 375 px phone', () => {
	const PHONE = { width: 375, height: 740 };
	const scrolledTo = (page: Page) => page.evaluate(() => window.scrollY);
	/** How far down the screen the "now" line is, as a share of the screen's height. */
	const nowAt = async (page: Page) => (await boxOf(page.locator('.now'))).y / PHONE.height;

	/** That hour of the day `days` after today, on the clocks of the zone. */
	function inZone(tz: string, days: number, hour: number): number {
		const today = datePartsInZone(Date.now(), tz);
		return zonedTimeToUtc({ ...today, day: today.day + days, hour, minute: 0 }, tz);
	}

	/**
	 * Ana's week, read where it is `hour` o'clock. A friend's slot tomorrow morning keeps the
	 * "nobody's free" card off the page, so that nothing above the grid changes when another
	 * slot arrives.
	 */
	async function weekAt(
		browser: Browser,
		hour: number,
		hasTouch = false
	): Promise<{ page: Page; bob: User; tz: string }> {
		const tz = zoneWhereItIs(hour);
		const ana = seedUser({ displayName: 'Ana', tz });
		const bob = seedUser({ displayName: 'Bob', tz });
		befriend(ana, bob);
		seedSlot(bob, { startsAt: inZone(tz, 1, 10) });
		const context = await browser.newContext({ viewport: PHONE, timezoneId: tz, hasTouch });
		await signIn(context, ana);
		return { page: await context.newPage(), bob, tz };
	}

	test('in the afternoon, at the present hour: the "now" line about a quarter of the way down the screen', async ({
		browser
	}) => {
		const { page } = await weekAt(browser, 13);
		await page.goto('/week');
		await started(page);

		// From the top the line would be well past the middle of the screen.
		expect(await scrolledTo(page)).toBeGreaterThan(100);
		const at = await nowAt(page);
		expect(at).toBeGreaterThan(0.2);
		expect(at).toBeLessThan(0.3);
		// Up and down only: the days have not moved.
		expect(await page.locator('.scroller').evaluate((grid) => grid.scrollLeft)).toBe(0);
		await page.context().close();
	});

	test('in the evening, as far down as the page goes: the present hour is on screen, above the bar', async ({
		browser
	}) => {
		const { page } = await weekAt(browser, 20);
		await page.goto('/week');
		await started(page);

		// The grid ends at 23:00, so the line cannot come up to a quarter of the way: the page is
		// at its end, and the line where that leaves it.
		const end = await page.evaluate(
			() => document.documentElement.scrollHeight - window.innerHeight
		);
		expect(end).toBeGreaterThan(300);
		expect(await scrolledTo(page)).toBeCloseTo(end, 0);
		const line = await boxOf(page.locator('.now'));
		const bar = await boxOf(page.getByRole('navigation', { name: 'Main' }));
		expect(line.y).toBeGreaterThan(PHONE.height / 4);
		expect(line.y).toBeLessThan(bar.y);

		// The same when the week is opened from another screen, which arrives at its top.
		const nav = page.getByRole('navigation', { name: 'Main' });
		await nav.getByRole('link', { name: 'Feed' }).click();
		await expect(page).toHaveURL('/');
		expect(await scrolledTo(page)).toBe(0);
		await nav.getByRole('link', { name: 'Week' }).click();
		await expect(page).toHaveURL('/week');
		await expect.poll(() => scrolledTo(page)).toBeGreaterThan(300);
		expect((await boxOf(page.locator('.now'))).y).toBeLessThan(bar.y);
		await page.context().close();
	});

	test('the 30-second refresh leaves the page where it is, and so does a refresh after the person has scrolled', async ({
		browser
	}) => {
		const { page, bob, tz } = await weekAt(browser, 20);
		// The clock is stopped before the page loads, so nothing on it moves but by this test.
		await openWithClockStopped(page, '/week');
		await expect.poll(() => scrolledTo(page)).toBeGreaterThan(300);
		const opened = await scrolledTo(page);

		const first = seedSlot(bob, { startsAt: inZone(tz, 2, 10) });
		await page.clock.fastForward(30_000);
		await expect(page.locator(`a[href$="/slots/${first.id}"]`)).toBeAttached();
		expect(await scrolledTo(page)).toBe(opened);

		// Back up to the morning, by hand.
		await page.evaluate(() => window.scrollTo(0, 40));
		const second = seedSlot(bob, { startsAt: inZone(tz, 3, 10) });
		await page.clock.fastForward(30_000);
		await expect(page.locator(`a[href$="/slots/${second.id}"]`)).toBeAttached();
		expect(await scrolledTo(page)).toBe(40);
		await page.context().close();
	});

	test('coming back to the week, and tapping its tab while on it, do not move the page again', async ({
		browser
	}) => {
		const { page } = await weekAt(browser, 20);
		await page.goto('/week');
		await started(page);
		expect(await scrolledTo(page)).toBeGreaterThan(300);

		// Up to the morning by hand, on to the post screen, and back: still at the top.
		await page.evaluate(() => window.scrollTo(0, 0));
		await hourOf(page, 'Tomorrow', '08:00').click();
		await expect(page).toHaveURL(/\/new\?day=/);
		await page.goBack();
		await expect(page).toHaveURL('/week');
		await expect(page.locator('.now')).toBeAttached();
		await started(page);
		expect(await scrolledTo(page)).toBe(0);

		// The Week tab, on the week: the page goes to its top, as any screen does, and stays.
		await page.evaluate(() => window.scrollTo(0, 40));
		await page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('link', { name: 'Week' })
			.click();
		await expect.poll(() => scrolledTo(page)).toBe(0);
		await started(page);
		expect(await scrolledTo(page)).toBe(0);
		await page.context().close();
	});

	test('today has only the hours that have not passed: in the afternoon none of the morning', async ({
		browser
	}) => {
		const { page, tz } = await weekAt(browser, 13);
		/** Today's first hour that can be tapped at `now`, as its link is named. */
		const first = (now: number) => {
			const [today] = dayOptions(now, tz);
			return `Add a time, Today ${stepLabel(tapHours(8, 23, today.firstStart)[0])}`;
		};
		const before = first(Date.now());

		await page.goto('/week');

		const hours = page.getByRole('list', { name: 'Add a time, Today, by hour' }).getByRole('link');
		const name = await hours.first().getAttribute('aria-label');
		expect([before, first(Date.now())]).toContain(name);
		expect(name).toMatch(/Today 1[34]:\d\d$/);
		for (const passed of ['08:00', '10:00', '12:00']) {
			await expect(hourOf(page, 'Today', passed)).toHaveCount(0);
		}
		// From there to the end of the grid, and tomorrow from its beginning.
		expect([9, 10]).toContain(await hours.count());
		await expect(hourOf(page, 'Today', '22:00')).toHaveCount(1);
		await expect(hourOf(page, 'Tomorrow', '08:00')).toHaveCount(1);
		await page.context().close();
	});

	test('the day names and each "+" stay at the top of the screen while the page is down the grid, over their own columns, and slide sideways with them', async ({
		browser
	}) => {
		const { page } = await weekAt(browser, 20, true);
		await page.goto('/week');
		await started(page);
		const days = page.getByRole('region');
		const name = (day: number) => days.nth(day).getByRole('heading', { level: 2 });
		const plus = (day: number) => days.nth(day).getByRole('link', { name: PLUS });
		const column = (day: number) => days.nth(day).locator('.track');
		/** What a tap at the middle of `locator` would land on: is it that element, or inside it? */
		const onTop = (locator: Locator) =>
			locator.evaluate((element) => {
				const { x, y, width, height } = element.getBoundingClientRect();
				const hit = document.elementFromPoint(x + width / 2, y + height / 2);
				return hit !== null && element.contains(hit);
			});
		/** Day `day` has its name at the top of the screen, and its "+" under it, over its column. */
		const expectHeld = async (day: number) => {
			await expect.poll(async () => (await boxOf(name(day))).y).toBeCloseTo(0, 0);
			const [title, add, track] = await Promise.all([
				boxOf(name(day)),
				boxOf(plus(day)),
				boxOf(column(day))
			]);
			for (const box of [title, add]) {
				expect(box.x).toBeGreaterThanOrEqual(track.x);
				expect(box.x + box.width).toBeLessThanOrEqual(track.x + track.width + 0.5);
			}
			expect(add.y).toBeGreaterThanOrEqual(title.y + title.height);
			expect(add.y + add.height).toBeLessThan(80);
			// The grid is under them, and they are what a tap there lands on.
			expect(track.y).toBeLessThan(0);
			expect(await onTop(name(day))).toBe(true);
			expect(await onTop(plus(day))).toBe(true);
		};

		// The page opened well down the grid. The three days in view are named.
		expect(await scrolledTo(page)).toBeGreaterThan(300);
		for (const day of [0, 1, 2]) await expectHeld(day);
		// Just under the names, an empty hour takes its tap as before; so do the bar and the button.
		const under = await boxOf(plus(1));
		const hit = await page.evaluate(
			({ x, y }) => document.elementFromPoint(x, y)?.closest('a')?.getAttribute('href') ?? '',
			{ x: under.x + under.width / 2, y: under.y + under.height + 30 }
		);
		expect(hit).toContain('start=');
		const bar = await boxOf(page.getByRole('navigation', { name: 'Main' }));
		expect(bar.y + bar.height).toBeCloseTo(PHONE.height, 0);
		expect(await onTop(page.getByRole('link', { name: "I'm free", exact: true }))).toBe(true);

		// A finger slides the days along: the names go with them.
		const touch = await page.context().newCDPSession(page);
		const slid = await scrolled(page, '.scroller', () =>
			swipe(touch, { x: 200, y: 400 }, { x: 20, y: 400 })
		);
		expect(slid).toBe(true);
		const first = await page.locator('.scroller').evaluate((grid, width) => {
			// The first day whose column begins right of the hour labels.
			const columns = [...grid.querySelectorAll('.track')];
			return columns.findIndex((track) => track.getBoundingClientRect().left >= width);
		}, 47);
		expect(first).toBeGreaterThan(0);
		for (const day of [first, first + 1]) await expectHeld(day);
		expect((await boxOf(name(0))).x).toBeLessThan(0);

		// At the top of the page they are where they always were: above the grid.
		await page.evaluate(() => window.scrollTo(0, 0));
		await expect.poll(async () => (await boxOf(name(first))).y).toBeGreaterThan(100);
		const [title, track] = await Promise.all([boxOf(name(first)), boxOf(column(first))]);
		expect(title.y + title.height).toBeLessThan(track.y);

		// And down the grid again, the "+" that rode along still opens its day.
		await page.evaluate(() => window.scrollTo(0, 400));
		await expectHeld(first);
		const day = /\/new\?day=(\d{4}-\d{2}-\d{2})$/.exec(
			(await plus(first).getAttribute('href')) ?? ''
		)?.[1];
		const at = await boxOf(plus(first));
		await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
		await expect(page).toHaveURL(`/new?day=${day}`);
		await page.context().close();
	});

	test('a page the person scrolled before its scripts started stays where they put it', async ({
		browser
	}) => {
		const { page } = await weekAt(browser, 20);
		let letThrough!: () => void;
		const held = new Promise<void>((resolve) => (letThrough = resolve));
		await page.route(/\/_app\/.*\.js$/, async (route) => {
			await held;
			await route.continue();
		});
		await page.goto('/week', { waitUntil: 'commit' });
		await expect(page.locator('.now')).toBeAttached();
		// The page as it arrives is at the top.
		expect(await scrolledTo(page)).toBe(0);
		await page.evaluate(() => window.scrollTo(0, 60));

		letThrough();
		await started(page);

		expect(await scrolledTo(page)).toBe(60);
		await page.context().close();
	});
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('the week is drawn, a block opens its slot, and "+" opens the post screen on its day', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		const slot = seedSlot(bob, { startsAt: dayAt(2, 18) });
		await signIn(context, ana);

		await page.goto('/week');

		const column = dayOf(page, slot.startsAt);
		const link = column.getByRole('link', { name: blockName('Bob', slot, 'open') });
		await expect(link).toBeVisible();
		await expect(link).toHaveAttribute('href', new RegExp(`^\\.?/slots/${slot.id}$`));

		await column.getByRole('link', { name: PLUS }).click();

		await expect(page).toHaveURL(`/new?day=${dateOf(slot.startsAt)}`);
		await expect(page.getByLabel('Day')).toHaveValue(dateOf(slot.startsAt));
	});

	test('an hour of a day is a plain link to the post screen starting on that hour: that day, one hour, no "Now" buttons, and Post makes the slot', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		befriend(ana, seedUser({ displayName: 'Bob' }));
		await signIn(context, ana);
		await page.goto('/week');

		const link = hourOf(page, 'Tomorrow', '18:00');
		const { day, start } = await leadsTo(link);
		expect(start).toBe('18:00');
		await link.click();

		await expect(page).toHaveURL(`/new?day=${day}&start=18:00`);
		await expectNoPresets(page);
		await expect(page.getByLabel('Day')).toHaveValue(day);
		await expect(page.getByLabel('Start')).toHaveValue('18:00');
		await expect(page.getByRole('radio', { name: '1 hour', exact: true })).toBeChecked();

		await page.getByRole('button', { name: 'Post' }).click();

		await expect(page).toHaveURL(/\/slots\/[\w-]+\?posted=1$/);
		const startsAt = Date.parse(`${day}T18:00:00Z`);
		expect(slotsOf(ana)).toMatchObject([{ startsAt, endsAt: startsAt + 60 * 60 * 1000 }]);
	});
});
