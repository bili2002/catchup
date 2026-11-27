import { expect, test, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { slots, users, type Slot, type User } from '#lib/server/db/schema.ts';
import { nextStart } from '#lib/presets.ts';
import { datePartsInZone, formatTime, formatTimeRange, zonedTimeToUtc } from '#lib/time.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { seedDb, seedSlot, seedUser, signIn } from '../../../e2e/seed.ts';

// Times are entered and shown in the viewer's zone. Pin one that is not UTC, so a time read in the
// wrong zone shows. The people here also have it stored: that is the zone a page rendered before
// (or without) scripts uses.
const SOFIA = 'Europe/Sofia';
test.use({ timezoneId: SOFIA });

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const NOW_30 = /^Now · 30 min \(\d\d:\d\d–\d\d:\d\d\)$/;
const SLOT_PAGE_POSTED = /\/slots\/[\w-]+\?posted=1$/;
const CONTACT_HEADING = 'How can a friend reach you?';

/** Someone a friend could reach, so the screen goes straight to the times. */
function poster(): User {
	return seedUser({ displayName: 'Ana', tz: SOFIA, phone: '+15550100' });
}

function slotsOf(user: User): Slot[] {
	return seedDb().select().from(slots).where(eq(slots.ownerId, user.id)).all();
}

function stored(user: User): User {
	return seedDb().select().from(users).where(eq(users.id, user.id)).get()!;
}

/** A link to the slot's page; written relative ("./slots/…") in a page rendered on the server. */
function slotLink(slot: Slot): RegExp {
	return new RegExp(`^\\.?/slots/${slot.id}$`);
}

function title(page: Page) {
	return page.getByRole('heading', { level: 1 });
}

/** 18:00 tomorrow in Sofia, and that day as the custom row's day field posts it. */
function tomorrowEvening(): { startsAt: number; day: string } {
	const today = datePartsInZone(Date.now(), SOFIA);
	const startsAt = zonedTimeToUtc({ ...today, day: today.day + 1, hour: 18, minute: 0 }, SOFIA);
	const date = datePartsInZone(startsAt, SOFIA);
	const twoDigits = (n: number) => String(n).padStart(2, '0');
	return { startsAt, day: `${date.year}-${twoDigits(date.month)}-${twoDigits(date.day)}` };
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
	await expect(title(page)).toHaveText(
		`You're free ${formatTimeRange(slot.startsAt, slot.endsAt, SOFIA)} today`
	);
}

test('one tap on "Now · 30 min" posts the slot and lands on its page, showing the range', async ({
	page,
	context
}) => {
	const ana = poster();
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);

	await expect(title(page)).toHaveText("I'm free");
	await page.getByRole('button', { name: NOW_30 }).click();

	await expectPostedNow(page, ana, 30);
});

test('a preset tapped while offline says so, keeps the screen, and can be tapped again', async ({
	page,
	context
}) => {
	const ana = poster();
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);
	const preset = page.getByRole('button', { name: NOW_30 });

	await context.setOffline(true);
	await preset.click();

	await expect(
		page.getByRole('status').filter({
			hasText: "You're offline, so nothing was posted. Tap again in a moment."
		})
	).toBeVisible();
	await expect(title(page)).toHaveText("I'm free");
	await expect(preset).toBeEnabled();
	expect(slotsOf(ana)).toHaveLength(0);

	await context.setOffline(false);
	await preset.click();

	await expectPostedNow(page, ana, 30);
});

test('the custom row posts a day, start and length read in the viewer’s zone, with the note', async ({
	page,
	context
}) => {
	const ana = poster();
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);
	const day = page.getByLabel('Day');
	const start = page.getByLabel('Start');

	// Today's past times are not offered: the list begins at the next quarter of an hour. (Late
	// in the evening today is not offered at all, and the list begins at tomorrow's midnight.)
	await expect(async () => {
		const next = nextStart(Date.now(), SOFIA);
		await expect(start.locator('option').first()).toHaveAttribute('value', next);
		await expect(start).toHaveValue(next);
	}).toPass();

	await day.selectOption({ label: 'Tomorrow' });
	await expect(start.locator('option')).toHaveCount(96);
	await start.selectOption('18:00');
	await page.getByLabel('For', { exact: true }).selectOption({ label: '1.5 h' });
	// The date "Tomorrow" stood for on this page, whatever the clock does next.
	const tomorrow = await day.inputValue();
	const [year, month, date] = tomorrow.split('-').map(Number);

	// A note that is too long is refused beside the note, and nothing that was picked is lost.
	await page.getByLabel('Note').fill('x'.repeat(81));
	await page.getByRole('button', { name: 'Post' }).click();
	await expect(page.getByText('Keep the note to 80 characters or fewer')).toBeVisible();
	await expect(page.getByLabel('Note')).toHaveAttribute('aria-invalid', 'true');
	await expect(day).toHaveValue(tomorrow);
	await expect(start).toHaveValue('18:00');
	await expect(page.getByLabel('For', { exact: true })).toHaveValue('90');
	expect(slotsOf(ana)).toHaveLength(0);

	await page.getByLabel('Note').fill('walking the dog, happy to chat');
	await page.getByRole('button', { name: 'Post' }).click();

	await expect(page).toHaveURL(SLOT_PAGE_POSTED);
	const posted = slotsOf(ana);
	expect(posted).toHaveLength(1);
	expect(posted[0]).toMatchObject({
		startsAt: zonedTimeToUtc({ year, month, day: date, hour: 18, minute: 0 }, SOFIA),
		note: 'walking the dog, happy to chat',
		status: 'open'
	});
	expect(posted[0].endsAt - posted[0].startsAt).toBe(90 * MINUTE_MS);
	await expect(title(page)).toContainText("You're free 18:00–19:30");
	await expect(page.getByText('“walking the dog, happy to chat”')).toBeVisible();
});

test('a first-time poster is asked how to be reached, once', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana', tz: SOFIA });
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);

	await expect(title(page)).toHaveText(CONTACT_HEADING);
	await expect(page.getByText('Only the friend who claims your slot sees this.')).toBeVisible();
	await expect(page.getByRole('button', { name: NOW_30 })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Post' })).toHaveCount(0);

	// Neither: refused, with what is missing.
	await page.getByRole('button', { name: 'Save and continue' }).click();
	await expect(
		page.getByText('Add a phone number or a note, so your friend knows how to reach you')
	).toBeVisible();

	// A number that cannot be dialled is refused beside its field, and the note is not saved
	// behind its back: the question is not answered until what was typed is right.
	await page.getByLabel('Phone number').fill('555 0100');
	await page.getByLabel('How to reach me').fill('WhatsApp, evenings');
	await page.getByRole('button', { name: 'Save and continue' }).click();
	await expect(page.getByText('Add your country code, e.g. +44')).toBeVisible();
	await expect(page.getByLabel('Phone number')).toHaveValue('555 0100');
	await expect(page.getByLabel('How to reach me')).toHaveValue('WhatsApp, evenings');
	expect(stored(ana)).toMatchObject({ phone: null, reachNote: null });

	await page.getByLabel('Phone number').fill('');
	await page.getByRole('button', { name: 'Save and continue' }).click();

	await expect(title(page)).toHaveText("I'm free");
	await expect(page.getByText("Saved. Now say when you're free.")).toBeVisible();
	await expect(page.getByRole('button', { name: NOW_30 })).toBeVisible();
	expect(stored(ana)).toMatchObject({ phone: null, reachNote: 'WhatsApp, evenings' });

	// Never again.
	await page.goto('/new');
	await expect(title(page)).toHaveText("I'm free");
	await expect(page.getByText(CONTACT_HEADING)).toHaveCount(0);
});

test('a preset that overlaps one of your slots says which, under the button', async ({
	page,
	context
}) => {
	const ana = poster();
	const startsAt = Date.now() - 10 * MINUTE_MS;
	const existing = seedSlot(ana, { startsAt, endsAt: startsAt + 2 * HOUR_MS });
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);

	await page.getByRole('button', { name: NOW_30 }).click();

	await expect(
		page.getByText(
			`You already have a slot from ${formatTime(existing.startsAt, SOFIA)} to ${formatTime(existing.endsAt, SOFIA)}`
		)
	).toBeVisible();
	await expect(page.getByRole('link', { name: 'See that slot' })).toHaveAttribute(
		'href',
		slotLink(existing)
	);
	await expect(title(page)).toHaveText("I'm free");
	expect(slotsOf(ana)).toHaveLength(1);
});

test('asking twice for exactly the same slot leads to the one slot both times', async ({
	page,
	context,
	baseURL
}) => {
	const ana = poster();
	await signIn(context, ana);
	const post = async () => {
		const response = await page.request.post('/new?/preset', {
			form: { preset: `tonight-${tomorrowEvening().startsAt}` },
			headers: { origin: baseURL! }
		});
		return (await response.json()) as { type: string; location?: string };
	};

	const first = await post();
	const second = await post();

	const posted = slotsOf(ana);
	expect(posted).toHaveLength(1);
	expect(first).toMatchObject({ type: 'redirect', location: `/slots/${posted[0].id}?posted=1` });
	expect(second).toEqual(first);
});

test('a post from someone friends could not reach is refused, whatever page it came from', async ({
	page,
	context,
	baseURL
}) => {
	const ana = seedUser({ displayName: 'Ana', tz: SOFIA });
	await signIn(context, ana);

	for (const [action, form] of [
		['preset', { preset: 'now-30' }],
		['custom', { day: tomorrowEvening().day, start: '18:00', length: '60' }]
	] as const) {
		const response = await page.request.post(`/new?/${action}`, {
			form,
			headers: { origin: baseURL! }
		});
		expect(((await response.json()) as { type: string }).type).toBe('failure');
	}

	expect(slotsOf(ana)).toHaveLength(0);
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('one tap on a preset posts it, labelled in the poster’s zone', async ({ page, context }) => {
		const ana = poster();
		await signIn(context, ana);
		const before = Date.now();
		await page.goto('/new');
		const after = Date.now();

		const button = page.getByRole('button', { name: NOW_30 });
		// The clock time on the button is Sofia's, of the minute the page was made in.
		const label = await button.innerText();
		expect([before, after].map((ms) => `(${formatTime(ms, SOFIA)}–`)).toContainEqual(
			label.slice(label.indexOf('('), label.indexOf('–') + 1)
		);
		await button.click();

		await expectPostedNow(page, ana, 30);
	});

	test('the first-time question is answered by the posting screen, and a preset then posts', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana', tz: SOFIA });
		await signIn(context, ana);
		await page.goto('/new');

		await expect(title(page)).toHaveText(CONTACT_HEADING);
		await page.getByLabel('Phone number').fill('+1 555 0100');
		await page.getByRole('button', { name: 'Save and continue' }).click();

		await expect(title(page)).toHaveText("I'm free");
		expect(stored(ana)).toMatchObject({ phone: '+15550100', reachNote: null });

		await page.getByRole('button', { name: /^Now · 1 hour/ }).click();
		await expectPostedNow(page, ana, 60);
	});

	test('a custom time that overlaps says which slot, in the poster’s zone, and keeps what was picked', async ({
		page,
		context
	}) => {
		const ana = poster();
		const evening = tomorrowEvening();
		const existing = seedSlot(ana, {
			startsAt: evening.startsAt,
			endsAt: evening.startsAt + HOUR_MS
		});
		await signIn(context, ana);
		await page.goto('/new');

		await page.getByLabel('Day').selectOption(evening.day);
		await page.getByLabel('Start').selectOption('18:30');
		await page.getByLabel('For', { exact: true }).selectOption({ label: '45 min' });
		await page.getByLabel('Note').fill('tea in hand');
		await page.getByRole('button', { name: 'Post' }).click();

		await expect(page.getByText('You already have a slot from 18:00 to 19:00')).toBeVisible();
		await expect(page.getByRole('link', { name: 'See that slot' })).toHaveAttribute(
			'href',
			slotLink(existing)
		);
		await expect(page.getByLabel('Day')).toHaveValue(evening.day);
		await expect(page.getByLabel('Start')).toHaveValue('18:30');
		await expect(page.getByLabel('For', { exact: true })).toHaveValue('45');
		await expect(page.getByLabel('Note')).toHaveValue('tea in hand');
		expect(slotsOf(ana)).toHaveLength(1);
	});

	test('a start time that has passed is refused beside the start field', async ({
		page,
		context
	}) => {
		const ana = poster();
		await signIn(context, ana);
		await page.goto('/new');
		// Midnight today has passed, unless this very minute is midnight: then there is nothing to try.
		const today = datePartsInZone(Date.now(), SOFIA);
		test.skip(today.hour === 0 && today.minute < 20, 'no start time of today has passed yet');

		await page.getByLabel('Day').selectOption({ label: 'Today' });
		await page.getByLabel('Start').selectOption('00:00');
		await page.getByLabel('For', { exact: true }).selectOption({ label: '30 min' });
		await page.getByRole('button', { name: 'Post' }).click();

		await expect(page.getByText('That time has already passed')).toBeVisible();
		await expect(page.getByLabel('Start')).toHaveValue('00:00');
		await expect(page.getByLabel('Start')).toHaveAttribute('aria-invalid', 'true');
		expect(slotsOf(ana)).toHaveLength(0);
	});
});
