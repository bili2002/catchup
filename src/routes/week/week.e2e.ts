import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Slot } from '#lib/server/db/schema.ts';
import { dayOptions } from '#lib/presets.ts';
import { dayLabel, dayOffset, formatTimeRange } from '#lib/time.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { befriend, seedSlot, seedUser, signIn } from '../../../e2e/seed.ts';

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
		.getByRole('link', { name: 'Add a time, Tomorrow' });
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
	await expect(page.getByRole('link', { name: /^Add a time, (?!Today)/ })).toHaveCount(6);
	const offered = [offeredBefore, dayOptions(Date.now(), 'UTC').length];
	expect(offered).toContain(await page.getByRole('link', { name: /^Add a time, / }).count());
	await expect(page.locator('a[href*="/slots/"]')).toHaveCount(0);
	// The hours of an empty week.
	await expect(page.getByText('08:00', { exact: true })).toBeVisible();
	await expect(page.getByText('23:00', { exact: true })).toBeAttached();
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
	await expect(page.getByRole('link', { name: 'Share your invite link' })).toHaveAttribute(
		'href',
		/^\.?\/friends$/
	);
	await expect(page.getByText(NOBODY)).toHaveCount(0);
	await expect(page.getByRole('heading', { level: 2 })).toHaveCount(7);
	await expect(dayOf(page, mine.startsAt).getByRole('link').last()).toHaveAccessibleName(
		blockName('You', mine, 'open')
	);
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

		// Every link in the grid is at least 44 px each way, in text of the smallest regular size.
		const column = dayOf(page, short.startsAt);
		const links = column.getByRole('link');
		await expect(links).toHaveCount(6);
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
		await hydrated(page);
		// The "+" of each day after today (today's is not there late in the evening).
		const add = (day: number) =>
			page
				.getByRole('region')
				.nth(day)
				.getByRole('link', { name: /^Add a time, / });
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
			await hydrated(page);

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

			// What is under each of them: itself on top, and (under at least one) a block of the grid.
			const stacks = await Promise.all(
				[...(await items.all()), free].map((link) =>
					link.evaluate((element) => {
						const { x, y, width, height } = element.getBoundingClientRect();
						const under = document.elementsFromPoint(x + width / 2, y + height / 2);
						return {
							onTop: under[0] === element || element.contains(under[0]),
							overBlock: under.some((found) => found.matches('a[href*="/slots/"]'))
						};
					})
				)
			);
			expect(stacks.every((stack) => stack.onTop)).toBe(true);
			expect(stacks.some((stack) => stack.overBlock)).toBe(true);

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

		await column.getByRole('link', { name: /^Add a time, / }).click();

		await expect(page).toHaveURL(`/new?day=${dateOf(slot.startsAt)}`);
		await expect(page.getByLabel('Day')).toHaveValue(dateOf(slot.startsAt));
	});
});
