import { expect, test, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { slots, type Slot, type User } from '#lib/server/db/schema.ts';
import { dayOptions, nextStart, presets } from '#lib/presets.ts';
import { formatTime, formatTimeRange, TZ_COOKIE, zonedTimeToUtc } from '#lib/time.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { seedDb, seedSlot, seedUser, signIn } from '../../../e2e/seed.ts';

// The rules of posting (repeats, refusals, who is told) are unit-tested in post.spec.ts and the
// time maths in presets.spec.ts. These tests are about the screen: what it shows, that its forms
// post with and without scripts, and where a refusal lands.
//
// Times are entered and shown in the viewer's zone. Pin one that is not UTC, so a time read in the
// wrong zone shows. The people here also have it stored: that is the zone a page rendered before
// (or without) scripts uses.
const SOFIA = 'Europe/Sofia';
test.use({ timezoneId: SOFIA });

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const NOW_30 = /^Now · 30 min \(\d\d:\d\d–\d\d:\d\d\)$/;
const SLOT_PAGE_POSTED = /\/slots\/[\w-]+\?posted=1$/;

/** Ana has given no phone number: nobody needs one to post, and nothing here asks for it. */
function poster(): User {
	return seedUser({ displayName: 'Ana', tz: SOFIA });
}

function slotsOf(user: User): Slot[] {
	return seedDb().select().from(slots).where(eq(slots.ownerId, user.id)).all();
}

function title(page: Page) {
	return page.getByRole('heading', { level: 1 });
}

/** A link to the slot's page; written relative ("./slots/…") in a page rendered on the server. */
function slotLink(slot: Slot): RegExp {
	return new RegExp(`^\\.?/slots/${slot.id}$`);
}

/**
 * A day the custom row offers that is two or three days ahead, as its day field posts it
 * ("2026-11-29"), and 18:00 on it in Sofia. Whatever the hour the suite runs at, that day is in
 * the list, is not today, and does not become today if midnight passes during a test.
 */
function laterDay(): { day: string; evening: number } {
	const day = dayOptions(Date.now(), SOFIA)[2].value;
	const [year, month, date] = day.split('-').map(Number);
	return { day, evening: zonedTimeToUtc({ year, month, day: date, hour: 18, minute: 0 }, SOFIA) };
}

/**
 * Opens `path` with the page's scripts held back: the page is on screen and its fields and
 * buttons work, as on a slow connection, but nothing has started. The function it returns lets
 * the scripts load and waits until they have taken over.
 */
async function openBeforeScripts(page: Page, path: string): Promise<() => Promise<void>> {
	let letThrough!: () => void;
	const held = new Promise<void>((resolve) => (letThrough = resolve));
	await page.route(/\/_app\/.*\.js$/, async (route) => {
		await held;
		await route.continue();
	});
	await page.goto(path, { waitUntil: 'commit' });
	return async () => {
		// Nothing has run yet: the layout writes this cookie when it starts.
		const cookies = await page.context().cookies();
		expect(cookies.some((cookie) => cookie.name === TZ_COOKIE)).toBe(false);
		letThrough();
		await hydrated(page);
	};
}

/** Checks the slot a "now" preset made, and that the slot page names its range. */
async function expectPostedNow(page: Page, owner: User, minutes: number): Promise<void> {
	await expect(page).toHaveURL(SLOT_PAGE_POSTED);
	const posted = slotsOf(owner);
	expect(posted).toHaveLength(1);
	const [slot] = posted;
	expect(page.url()).toContain(`/slots/${slot.id}?`);
	expect(slot.endsAt - slot.startsAt).toBe(minutes * MINUTE_MS);
	// From the start of the minute it was tapped in.
	expect(slot.startsAt % MINUTE_MS).toBe(0);
	expect(Date.now() - slot.startsAt).toBeGreaterThanOrEqual(0);
	expect(Date.now() - slot.startsAt).toBeLessThan(2 * MINUTE_MS);
	// A slot that has begun is "today" to the slot page at any hour.
	await expect(title(page)).toHaveText(
		`You're free ${formatTimeRange(slot.startsAt, slot.endsAt, SOFIA)} today`
	);
}

test('one tap on "Now · 30 min" posts the slot and lands on its page; with no signal it says so and can be tapped again', async ({
	page,
	context
}) => {
	const ana = poster();
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);
	await expect(title(page)).toHaveText("I'm free");
	// The times at once, with no question about how to be reached first.
	await expect(page.getByLabel('Phone number')).toHaveCount(0);
	await expect(page.getByText('reach you')).toHaveCount(0);
	const preset = page.getByRole('button', { name: NOW_30 });

	await context.setOffline(true);
	await preset.click();

	await expect(
		page.getByRole('status').filter({
			hasText: "You're offline, so nothing was posted. Tap again in a moment."
		})
	).toBeVisible();
	await expect(title(page)).toHaveText("I'm free");
	// The button was off while the post was under way; it is back, and still where focus is.
	await expect(preset).toBeEnabled();
	await expect(preset).toBeFocused();
	expect(slotsOf(ana)).toHaveLength(0);

	await context.setOffline(false);
	await preset.click();

	await expectPostedNow(page, ana, 30);
});

test('the custom row keeps what was picked before the scripts started, says what is wrong beside the field, and posts in the viewer’s zone', async ({
	page,
	context
}) => {
	const ana = poster();
	const later = laterDay();
	await signIn(context, ana);
	const startScripts = await openBeforeScripts(page, '/new');
	const day = page.getByLabel('Day');
	const start = page.getByLabel('Start');
	const length = page.getByLabel('For', { exact: true });
	const note = page.getByLabel('Note');

	// The note's limit is not announced: it is said only when it is passed. Its hint is a
	// placeholder, not a note already written.
	await expect(note).toHaveAttribute('placeholder', "let's yap / league duo?");
	await expect(note).toHaveValue('');
	await expect(page.getByText('characters')).toHaveCount(0);

	// Picked and typed while the page is still loading its scripts.
	await day.selectOption(later.day);
	await start.selectOption('18:00');
	await length.selectOption({ label: '1.5 h' });
	await note.fill('x'.repeat(81));
	await startScripts();

	await expect(day).toHaveValue(later.day);
	await expect(start).toHaveValue('18:00');
	await expect(length).toHaveValue('90');
	await expect(note).toHaveValue('x'.repeat(81));

	// On the first day offered, times that have passed are not: the list begins at the next quarter
	// of an hour. (Late in the evening that day is tomorrow, and its list begins at midnight.)
	await day.selectOption({ index: 0 });
	await expect(async () => {
		const next = nextStart(Date.now(), SOFIA);
		expect(await start.locator('option').first().getAttribute('value')).toBe(next);
	}).toPass();
	await day.selectOption(later.day);
	await expect(start.locator('option')).toHaveCount(96);
	await expect(start).toHaveValue('18:00');

	// A note that is too long is refused beside the note. Focus goes there, and nothing is lost.
	await page.getByRole('button', { name: 'Post' }).click();
	await expect(page.getByRole('alert')).toHaveText('Keep the note to 80 characters or fewer');
	await expect(page.locator('#note-error')).toHaveText('Keep the note to 80 characters or fewer');
	await expect(note).toHaveAttribute('aria-invalid', 'true');
	await expect(note).toHaveAttribute('aria-describedby', 'note-error');
	await expect(note).toBeFocused();
	await expect(day).toHaveValue(later.day);
	await expect(start).toHaveValue('18:00');
	await expect(length).toHaveValue('90');
	expect(slotsOf(ana)).toHaveLength(0);

	await note.fill('walking the dog, happy to chat');
	await page.getByRole('button', { name: 'Post' }).click();

	await expect(page).toHaveURL(SLOT_PAGE_POSTED);
	const posted = slotsOf(ana);
	expect(posted).toHaveLength(1);
	expect(posted[0]).toMatchObject({
		startsAt: later.evening,
		endsAt: later.evening + 90 * MINUTE_MS,
		note: 'walking the dog, happy to chat',
		status: 'open'
	});
	await expect(title(page)).toContainText("You're free 18:00–19:30");
	await expect(page.getByText('walking the dog, happy to chat', { exact: true })).toBeVisible();
});

/**
 * Two days the custom row offers, two and three days ahead, as the address and the day field
 * name them. Like `laterDay`: on offer whatever the hour, also if midnight passes during a test.
 */
function askedDays(): { asked: string; other: string } {
	const [, , asked, other] = dayOptions(Date.now(), SOFIA);
	return { asked: asked.value, other: other.value };
}

test('the address can name the day; a day picked on the screen comes first, also one picked before the scripts started', async ({
	page,
	context
}) => {
	const ana = poster();
	const { asked, other } = askedDays();
	const [year, month, date] = other.split('-').map(Number);
	const evening = zonedTimeToUtc({ year, month, day: date, hour: 18, minute: 0 }, SOFIA);
	seedSlot(ana, { startsAt: evening, endsAt: evening + HOUR_MS });
	await signIn(context, ana);
	const startScripts = await openBeforeScripts(page, `/new?day=${asked}`);
	const day = page.getByLabel('Day');

	// As the page arrives, before anything runs.
	await expect(day).toHaveValue(asked);

	await day.selectOption(other);
	await startScripts();
	await expect(day).toHaveValue(other);

	// A refused post comes back with the day that was picked, not the address's.
	await page.getByLabel('Start').selectOption('18:30');
	await page.getByRole('button', { name: 'Post' }).click();
	await expect(page.locator('#when-error')).toHaveText(
		'You already have a slot from 18:00 to 19:00'
	);
	await expect(day).toHaveValue(other);
});

/** The one-tap buttons: "Now · 30 min (…)", "Now · 1 hour (…)" and, until late, "Tonight · …". */
const PRESETS = /^(Now|Tonight) · /;

/** The screen as it is when opened for a day: the custom row alone, under the title. */
async function expectNoPresets(page: Page): Promise<void> {
	await expect(title(page)).toHaveText("I'm free");
	await expect(page.getByRole('button', { name: PRESETS })).toHaveCount(0);
	await expect(page.getByRole('heading', { level: 2 })).toHaveCount(0);
	await expect(page.getByRole('button')).toHaveText(['Post']);
}

/** 18:00 on `day` ("2026-11-29") in Sofia. */
function eveningOf(day: string): number {
	const [year, month, date] = day.split('-').map(Number);
	return zonedTimeToUtc({ year, month, day: date, hour: 18, minute: 0 }, SOFIA);
}

test('opened for a day and a start time, the screen is that day, that start and one hour, without the "Now" buttons; a refused post keeps all of it', async ({
	page,
	context
}) => {
	const ana = poster();
	const { asked } = askedDays();
	const evening = eveningOf(asked);
	seedSlot(ana, { startsAt: evening, endsAt: evening + HOUR_MS });
	await signIn(context, ana);
	const startScripts = await openBeforeScripts(page, `/new?day=${asked}&start=18:30`);
	const day = page.getByLabel('Day');
	const start = page.getByLabel('Start');
	const length = page.getByLabel('For', { exact: true });

	// As the page arrives, and again once its scripts have started.
	for (const step of [async () => {}, startScripts]) {
		await step();
		await expectNoPresets(page);
		await expect(day).toHaveValue(asked);
		await expect(start).toHaveValue('18:30');
		await expect(length).toHaveValue('60');
	}

	// Refused: it overlaps the slot at 18:00. The answer is a page whose address names no day.
	await page.getByRole('button', { name: 'Post' }).click();
	await expect(page.locator('#when-error')).toHaveText(
		'You already have a slot from 18:00 to 19:00'
	);
	await expect(page).toHaveURL('/new');
	await expectNoPresets(page);
	await expect(day).toHaveValue(asked);
	await expect(start).toHaveValue('18:30');
	await expect(length).toHaveValue('60');

	// And again, with a start picked on the screen: that comes first.
	await start.selectOption('18:45');
	await page.getByRole('button', { name: 'Post' }).click();
	await expect(page.locator('#when-error')).toBeVisible();
	await expectNoPresets(page);
	await expect(start).toHaveValue('18:45');

	await start.selectOption('19:00');
	await page.getByRole('button', { name: 'Post' }).click();

	await expect(page).toHaveURL(SLOT_PAGE_POSTED);
	expect(
		slotsOf(ana)
			.map((slot) => slot.startsAt - evening)
			.sort((a, b) => a - b)
	).toEqual([0, HOUR_MS]);
	expect(slotsOf(ana).map((slot) => slot.endsAt - slot.startsAt)).toEqual([HOUR_MS, HOUR_MS]);
});

test('a day in the form\'s hidden field that the screen does not offer is not believed: the refusal comes back with the "Now" buttons', async ({
	page,
	context
}) => {
	const ana = poster();
	const { asked } = askedDays();
	const evening = eveningOf(asked);
	seedSlot(ana, { startsAt: evening, endsAt: evening + HOUR_MS });
	await signIn(context, ana);
	await page.goto(`/new?day=${asked}&start=18:30`);
	await hydrated(page);
	await expectNoPresets(page);
	const carried = page.locator('input[name="asked"]');
	await expect(carried).toHaveValue(asked);

	// As a made-up post would send it. Refused for its time: it overlaps the slot at 18:00.
	await carried.evaluate((field: HTMLInputElement) => (field.value = '2020-01-01'));
	await page.getByRole('button', { name: 'Post' }).click();

	await expect(page.locator('#when-error')).toHaveText(
		'You already have a slot from 18:00 to 19:00'
	);
	await expect(page.getByRole('button', { name: NOW_30 })).toBeVisible();
	await expect(page.getByRole('heading', { level: 2 })).toHaveText('Or pick a time');
	await expect(carried).toHaveCount(0);
	// What was picked is kept all the same.
	await expect(page.getByLabel('Day')).toHaveValue(asked);
	await expect(page.getByLabel('Start')).toHaveValue('18:30');
});

test('a start the form does not offer is ignored, and so is a start with no day beside it: that screen has its "Now" buttons', async ({
	page,
	context
}) => {
	await signIn(context, poster());
	const { asked } = askedDays();
	const start = page.getByLabel('Start');
	/** The start the form picks by itself, read again at each try: it moves on with the clock. */
	const expectDefaultStart = () =>
		expect(async () => {
			expect(await start.inputValue()).toBe(nextStart(Date.now(), SOFIA));
		}).toPass({ timeout: 5000 });

	// The page is not even told of a start it will not use; of one it will, it is.
	const refusedStart = await page.goto(`/new?day=${asked}&start=18:10`);
	expect(await refusedStart!.text()).not.toContain('18:10');
	const offeredStart = await page.goto(`/new?day=${asked}&start=18:15`);
	expect(await offeredStart!.text()).toContain('start:"18:15"');

	// Off the quarter-hours, not a time of day, and not a time at all.
	for (const value of ['18:10', '25:00', '%3Cscript%3E', '']) {
		await page.goto(`/new?day=${asked}&start=${value}`);
		await expect(page.getByLabel('Day')).toHaveValue(asked);
		await expectDefaultStart();
		// The day is one on offer, so the screen is still the one for a day.
		await expectNoPresets(page);
	}

	// No day, or a day that is not on offer: the screen as it always was.
	for (const address of ['/new?start=18:00', '/new?day=2020-01-01&start=18:00', '/new']) {
		await page.goto(address);
		await expectDefaultStart();
		await expect(page.getByRole('button', { name: NOW_30 })).toBeVisible();
		await expect(page.getByRole('button', { name: /^Now · 1 hour/ })).toBeVisible();
		await expect(page.getByRole('heading', { level: 2 })).toHaveText('Or pick a time');
	}
});

test('a day the screen does not offer, or anything else in the address, is ignored', async ({
	page,
	context
}) => {
	await signIn(context, poster());
	const day = page.getByLabel('Day');

	for (const value of ['2020-01-01', '2126-11-27', '%3Cscript%3E', '']) {
		await page.goto(`/new?day=${value}`);
		// The first day on offer, read again at each try: it moves on at 23:46 and at midnight.
		await expect(async () => {
			expect(await day.inputValue()).toBe(dayOptions(Date.now(), SOFIA)[0].value);
		}).toPass({ timeout: 5000 });
	}
});

test('a preset that overlaps one of your slots says which, under the button', async ({
	page,
	context
}) => {
	const ana = poster();
	// A slot under way: "now" overlaps it at any hour, and the message names clock times only.
	const startsAt = Date.now() - 10 * MINUTE_MS;
	const existing = seedSlot(ana, { startsAt, endsAt: startsAt + 2 * HOUR_MS });
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);
	const preset = page.getByRole('button', { name: NOW_30 });

	await preset.click();

	await expect(page.getByRole('alert')).toContainText(
		`You already have a slot from ${formatTime(existing.startsAt, SOFIA)} to ${formatTime(existing.endsAt, SOFIA)}`
	);
	await expect(page.getByRole('link', { name: 'See that slot' })).toHaveAttribute(
		'href',
		slotLink(existing)
	);
	await expect(title(page)).toHaveText("I'm free");
	// Nothing in this form is at fault, so focus stays on the button that was tapped.
	await expect(preset).toBeFocused();
	expect(slotsOf(ana)).toHaveLength(1);
});

test('the times on the buttons move on with the minute, by the server’s clock', async ({
	page,
	context
}) => {
	const ana = poster();
	await signIn(context, ana);
	// The page's clock is stopped an hour behind the real time, as on a phone set wrongly. Time
	// on the page moves only when this test says so.
	const before = Date.now();
	await page.clock.install({ time: before - HOUR_MS });
	await page.clock.pauseAt(before - HOUR_MS);
	await page.goto('/new');
	await hydrated(page);
	const after = Date.now();
	const preset = page.getByRole('button', { name: /^Now · 30 min/ });

	// The minute the server made the page in: the one this test began in, or the next.
	const label = await preset.innerText();
	const made = [before, after].find((ms) => presets(ms, SOFIA)[0].label === label);
	expect(made, `"${label}" is not a minute this test ran in`).toBeDefined();

	for (const minutes of [1, 2]) {
		await page.clock.fastForward(MINUTE_MS);
		await expect(preset).toHaveText(presets(made! + minutes * MINUTE_MS, SOFIA)[0].label);
	}
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('one tap on a preset posts it, labelled in the poster’s zone', async ({ page, context }) => {
		const ana = poster();
		await signIn(context, ana);
		const before = Date.now();
		await page.goto('/new');
		const after = Date.now();

		await expect(title(page)).toHaveText("I'm free");
		await expect(page.getByLabel('Phone number')).toHaveCount(0);
		const button = page.getByRole('button', { name: NOW_30 });
		// The clock time on the button is Sofia's, of the minute the page was made in.
		expect([before, after].map((ms) => presets(ms, SOFIA)[0].label)).toContain(
			await button.innerText()
		);
		await button.click();

		await expectPostedNow(page, ana, 30);
	});

	test('a custom time that overlaps says which slot, in the poster’s zone, beside the day and start, and keeps what was picked', async ({
		page,
		context
	}) => {
		const ana = poster();
		const later = laterDay();
		const existing = seedSlot(ana, { startsAt: later.evening, endsAt: later.evening + HOUR_MS });
		await signIn(context, ana);
		await page.goto('/new');
		const day = page.getByLabel('Day');
		const start = page.getByLabel('Start');

		await day.selectOption(later.day);
		await start.selectOption('18:30');
		await page.getByLabel('For', { exact: true }).selectOption({ label: '45 min' });
		await page.getByLabel('Note').fill('tea in hand');
		await page.getByRole('button', { name: 'Post' }).click();

		await expect(page.locator('#when-error')).toHaveText(
			'You already have a slot from 18:00 to 19:00'
		);
		await expect(page.getByRole('link', { name: 'See that slot' })).toHaveAttribute(
			'href',
			slotLink(existing)
		);
		// The message is about the day and the start together: both say so.
		for (const field of [day, start]) {
			await expect(field).toHaveAttribute('aria-invalid', 'true');
			await expect(field).toHaveAttribute('aria-describedby', 'when-error');
		}
		await expect(day).toHaveValue(later.day);
		await expect(start).toHaveValue('18:30');
		await expect(page.getByLabel('For', { exact: true })).toHaveValue('45');
		await expect(page.getByLabel('Note')).toHaveValue('tea in hand');
		expect(slotsOf(ana)).toHaveLength(1);
	});

	test('opened for a day and a start time: no "Now" buttons, also on the page that answers a refused post', async ({
		page,
		context
	}) => {
		const ana = poster();
		const { asked } = askedDays();
		const evening = eveningOf(asked);
		seedSlot(ana, { startsAt: evening, endsAt: evening + HOUR_MS });
		await signIn(context, ana);
		await page.goto(`/new?day=${asked}&start=18:30`);
		const day = page.getByLabel('Day');
		const start = page.getByLabel('Start');

		await expectNoPresets(page);
		await expect(day).toHaveValue(asked);
		await expect(start).toHaveValue('18:30');
		await expect(page.getByLabel('For', { exact: true })).toHaveValue('60');

		await page.getByRole('button', { name: 'Post' }).click();

		await expect(page.locator('#when-error')).toHaveText(
			'You already have a slot from 18:00 to 19:00'
		);
		await expect(page).toHaveURL('/new?/custom');
		await expectNoPresets(page);
		await expect(day).toHaveValue(asked);
		await expect(start).toHaveValue('18:30');

		// Refused once more, and it is still the screen for a day.
		await start.selectOption('18:45');
		await page.getByRole('button', { name: 'Post' }).click();
		await expect(page.locator('#when-error')).toBeVisible();
		await expectNoPresets(page);
		await expect(start).toHaveValue('18:45');

		await start.selectOption('19:15');
		await page.getByRole('button', { name: 'Post' }).click();

		await expect(page).toHaveURL(SLOT_PAGE_POSTED);
		expect(
			slotsOf(ana)
				.map((slot) => slot.startsAt - evening)
				.sort((a, b) => a - b)
		).toEqual([0, 75 * MINUTE_MS]);
	});
});
