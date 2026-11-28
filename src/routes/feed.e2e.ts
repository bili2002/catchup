import { expect, test, type Locator, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { slots, type Slot } from '#lib/server/db/schema.ts';
import { formatTimeRange } from '#lib/time.ts';
import { hydrated } from '../../e2e/hydration.ts';
import { befriend, seedDb, seedSlot, seedUser, signIn } from '../../e2e/seed.ts';

// The times on the page are in the browser's zone: pin it, so the expected text can be worked out.
test.use({ timezoneId: 'UTC' });

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const NOBODY = "Nobody's free right now";
const NO_FRIENDS = "Only friends see each other's times";

/** The card of the slot with that note. Found by its note, never by its place in the list. */
function card(page: Page, note: string): Locator {
	return page.getByRole('article').filter({ has: page.getByText(note, { exact: true }) });
}

/** The section under that heading. */
function section(page: Page, title: string): Locator {
	return page.getByRole('region', { name: title, exact: true });
}

function range(slot: Slot): string {
	return formatTimeRange(slot.startsAt, slot.endsAt, 'UTC');
}

function stored(slot: Slot): Slot {
	return seedDb().select().from(slots).where(eq(slots.id, slot.id)).get()!;
}

function moveSlot(slot: Slot, startsAt: number, endsAt: number): void {
	seedDb().update(slots).set({ startsAt, endsAt }).where(eq(slots.id, slot.id)).run();
}

/**
 * That hour of tomorrow's date (UTC), for a slot that must be under "Tomorrow" whenever the tests
 * run. A time counted in hours from now will not do: 26 hours ahead is tomorrow until 22:00 and
 * the day after from then on.
 */
function tomorrowAt(hour: number): number {
	const today = new Date();
	return Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1, hour);
}

/**
 * Opens `path` with the page's clock stopped from before it loads: time on the page moves only
 * when the test calls `page.clock.fastForward`. So the page never refreshes by itself while the
 * test is busy, however slow the machine, and its 30-second timer starts at exactly zero.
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

test("a friend's open slot shows who, when and the note, opens its page, and can be claimed", async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob' });
	const niko = seedUser({ displayName: 'Niko' });
	befriend(ana, bob);
	const slot = seedSlot(bob, { note: 'walking the dog' });
	// Niko joined but is not connected with Ana.
	seedSlot(niko, { note: 'not for Ana' });
	await signIn(context, ana);
	await page.goto('/');
	await hydrated(page);

	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hi, Ana');
	const bobs = card(page, 'walking the dog');
	await expect(bobs.getByRole('link')).toHaveText(`Bob ${range(slot)}`);
	await expect(bobs.getByRole('link')).toHaveAttribute('href', `/slots/${slot.id}`);
	// Every such button is called "Claim"; its description says whose slot and when.
	await expect(bobs.getByRole('button', { name: 'Claim' })).toHaveAccessibleDescription(
		`Bob ${range(slot)}`
	);
	// The note is in italics, with no quotation marks around it.
	await expect(bobs.getByText('walking the dog', { exact: true })).toHaveCSS(
		'font-style',
		'italic'
	);
	await expect(page.getByRole('article')).toHaveCount(1);
	await expect(page.getByText(NOBODY)).toHaveCount(0);
	await expect(page.getByText(NO_FRIENDS)).toHaveCount(0);
	// Nothing about Ana herself beyond her name is in the page, seen or unseen, and nothing
	// that identifies anyone else: a slot comes with its owner's name, not their id.
	const html = await page.content();
	expect(html).not.toContain(ana.inviteToken);
	expect(html).not.toContain('15550100');
	expect(html).not.toContain(bob.id);
	expect(html).not.toContain(niko.id);

	// The whole card is the link: a tap on its edge, away from the text, opens the slot.
	await bobs.click({ position: { x: 6, y: 6 } });
	await expect(page).toHaveURL(`/slots/${slot.id}`);
	expect(stored(slot)).toMatchObject({ status: 'open', claimedBy: null });

	await page.goBack();
	await card(page, 'walking the dog').getByRole('button', { name: 'Claim' }).click();

	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toContainText("It's yours — call Bob");
	expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: ana.id });
});

test('each card says where its slot stands for the person looking', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	const teo = seedUser({ displayName: 'Teo' });
	// Mira is Teo's friend, not Ana's: she holds one of Teo's slots.
	const mira = seedUser({ displayName: 'Mira' });
	befriend(ana, bob);
	befriend(ana, teo);
	befriend(teo, mira);
	const at = (hours: number) => ({ startsAt: Date.now() + hours * HOUR_MS });
	const mineOpen = seedSlot(ana, { note: 'mine, open', ...at(1) });
	seedSlot(ana, { note: 'mine, claimed', claimedBy: bob.id, ...at(3) });
	seedSlot(ana, { note: 'mine, given back', releasedBy: teo.id, ...at(5) });
	seedSlot(bob, { note: 'open', ...at(7) });
	seedSlot(bob, { note: 'claimed by me', claimedBy: ana.id, ...at(9) });
	seedSlot(teo, { note: 'taken', claimedBy: mira.id, ...at(11) });
	seedSlot(teo, { note: 'cancelled on me', status: 'cancelled', claimedBy: ana.id, ...at(13) });
	await signIn(context, ana);
	await page.goto('/');

	await expect(page.getByRole('article')).toHaveCount(7);

	await expect(card(page, 'mine, open').getByRole('link')).toHaveText(`You ${range(mineOpen)}`);
	await expect(card(page, 'mine, open').getByText('Open to your friends')).toBeVisible();
	await expect(card(page, 'mine, claimed').getByRole('link')).toContainText('You');
	await expect(card(page, 'mine, claimed').getByText('Bob will call you')).toBeVisible();
	await expect(card(page, 'mine, given back').getByRole('link')).toContainText('You');
	await expect(
		card(page, 'mine, given back').getByText("Teo can't make it — open again")
	).toBeVisible();

	await expect(card(page, 'open').getByRole('link')).toContainText('Bob');
	await expect(card(page, 'claimed by me').getByRole('link')).toContainText('Bob');
	await expect(card(page, 'claimed by me').getByText("You're calling Bob")).toBeVisible();

	// Taken: whose it is and that it is taken. Who took it is not in the page at all.
	await expect(card(page, 'taken').getByRole('link')).toContainText('Teo');
	await expect(card(page, 'taken').getByText('Taken', { exact: true })).toBeVisible();
	const html = await page.content();
	expect(html).not.toContain('Mira');
	for (const other of [bob, teo, mira]) expect(html).not.toContain(other.id);
	await expect(card(page, 'cancelled on me').getByText('Teo had to cancel this one')).toBeVisible();

	// The two with nothing left to do are drawn muted; the rest are not.
	await expect(card(page, 'taken')).toContainClass('muted');
	await expect(card(page, 'cancelled on me')).toContainClass('muted');
	await expect(page.locator('article.muted')).toHaveCount(2);
	// One slot can be claimed, so there is one button.
	await expect(page.getByRole('button')).toHaveCount(1);
	await expect(card(page, 'open').getByRole('button', { name: 'Claim' })).toBeVisible();
});

test('slots under way come first under "Now", and later days under their own heading', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	// Seeded out of order. An hour ahead may be either side of midnight, so "Later today" is left
	// to the unit tests.
	seedSlot(bob, { note: 'a day away', startsAt: tomorrowAt(11) });
	seedSlot(bob, { note: 'under way', startsAt: Date.now() - 10 * MINUTE_MS });
	await signIn(context, ana);
	await page.goto('/');

	await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Now', 'Tomorrow']);
	await expect(section(page, 'Now').getByRole('article')).toHaveCount(1);
	await expect(section(page, 'Now').getByText('under way', { exact: true })).toBeVisible();
	await expect(section(page, 'Tomorrow').getByRole('article')).toHaveCount(1);
	await expect(section(page, 'Tomorrow').getByText('a day away', { exact: true })).toBeVisible();
});

test('with no friends yet, the feed explains and points to Friends to share a link', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/');

	await expect(page.getByText(NO_FRIENDS)).toBeVisible();
	await expect(page.getByText('so start by sending a friend your link.')).toBeVisible();
	await expect(page.getByRole('link', { name: 'Share your link', exact: true })).toHaveAttribute(
		'href',
		'/friends'
	);
	await expect(page.getByText(NOBODY)).toHaveCount(0);
	await expect(page.getByRole('article')).toHaveCount(0);

	// Her own slot shows, and so does the explanation: nobody can see that slot yet.
	seedSlot(ana, { note: 'free after lunch' });
	await page.reload();

	await expect(card(page, 'free after lunch').getByText('Open to your friends')).toBeVisible();
	await expect(page.getByText(NO_FRIENDS)).toBeVisible();
});

test('with friends but nothing posted, the feed says so and offers "I\'m free"', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	// Over an hour ago: it is not history, it is nowhere.
	seedSlot(bob, { note: 'this morning', startsAt: Date.now() - 3 * HOUR_MS });
	await signIn(context, ana);
	await page.goto('/');

	await expect(page.getByText(NOBODY)).toBeVisible();
	await expect(page.getByRole('main').getByRole('link', { name: "I'm free" })).toHaveAttribute(
		'href',
		'/new'
	);
	await expect(page.getByText(NO_FRIENDS)).toHaveCount(0);
	await expect(page.getByRole('article')).toHaveCount(0);
	await expect(page.getByRole('heading', { level: 2 })).toHaveCount(0);

	// Her own slot is not "nobody".
	seedSlot(ana, { note: 'free after lunch' });
	await page.reload();

	await expect(card(page, 'free after lunch')).toBeVisible();
	await expect(page.getByText(NOBODY)).toHaveCount(0);
});

test.describe('staying fresh', () => {
	test('new slots appear, begun ones move to "Now" and ended ones go, every 30 seconds', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		const first = seedSlot(bob, { note: 'first', startsAt: tomorrowAt(11) });
		await signIn(context, ana);
		await openWithClockStopped(page, '/');
		await expect(section(page, 'Tomorrow').getByText('first', { exact: true })).toBeVisible();
		let loads = 0;
		page.on('load', () => loads++);
		const requests: string[] = [];
		page.on('request', (request) => requests.push(new URL(request.url()).pathname));

		seedSlot(bob, { note: 'second', startsAt: tomorrowAt(13) });
		// Not yet: the page asks every 30 seconds, not more often.
		await page.clock.fastForward(29_999);
		expect(requests).toEqual([]);
		await expect(page.getByRole('article')).toHaveCount(1);

		await page.clock.fastForward(1);
		await expect(card(page, 'second')).toBeVisible();

		// The first one begins...
		moveSlot(first, Date.now() - MINUTE_MS, Date.now() + HOUR_MS);
		await page.clock.fastForward(30_000);
		await expect(section(page, 'Now').getByText('first', { exact: true })).toBeVisible();

		// ...and ends.
		moveSlot(first, Date.now() - HOUR_MS, Date.now() - MINUTE_MS);
		await page.clock.fastForward(30_000);
		await expect(card(page, 'first')).toHaveCount(0);
		await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Tomorrow']);
		await expect(card(page, 'second')).toBeVisible();
		expect(loads).toBe(0);
	});

	test('coming back to the window brings the news at once, without waiting for the timer', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		seedSlot(bob, { note: 'first', startsAt: tomorrowAt(11) });
		await signIn(context, ana);
		// The clock never moves in this test, so the timer cannot be what refreshes the page.
		await openWithClockStopped(page, '/');
		await expect(card(page, 'first')).toBeVisible();
		let loads = 0;
		page.on('load', () => loads++);

		seedSlot(bob, { note: 'second', startsAt: tomorrowAt(13) });
		await page.evaluate(() => window.dispatchEvent(new Event('focus')));

		await expect(card(page, 'second')).toBeVisible();
		expect(loads).toBe(0);
	});
});

test.describe('on a phone-sized screen', () => {
	test.use({ viewport: { width: 375, height: 667 } });

	test('a Claim button scrolled down to the bottom bar takes no taps meant for the bar', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		// More open slots than fit on the screen, an hour apart.
		for (let hour = 7; hour < 21; hour++) seedSlot(bob, { startsAt: tomorrowAt(hour) });
		await signIn(context, ana);
		const posts: string[] = [];
		page.on('request', (request) => {
			if (request.method() === 'POST') posts.push(new URL(request.url()).pathname);
		});

		for (const [name, href] of [
			['Feed', '/'],
			['Friends', '/friends'],
			['Settings', '/settings']
		]) {
			await page.goto('/');
			const tab = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });
			const box = (await tab.boundingBox())!;
			const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
			// Scroll one of the Claim buttons to the height of the bar's middle.
			const under = await page.evaluate(({ x, y }) => {
				const button = document.querySelectorAll('article button')[8];
				const before = button.getBoundingClientRect();
				window.scrollBy(0, before.top + before.height / 2 - y);
				const after = button.getBoundingClientRect();
				return {
					level: after.top < y && y < after.bottom,
					exactly: after.left < x && x < after.right
				};
			}, point);
			expect(under.level, name).toBe(true);
			// The buttons sit at the left of their cards: one is right behind the middle of "Feed".
			if (name === 'Feed') expect(under.exactly).toBe(true);

			// What is at that point of the screen is the tab, not something of a card's.
			expect(
				await tab.evaluate(
					(link, { x, y }) => link.contains(document.elementFromPoint(x, y)),
					point
				),
				name
			).toBe(true);

			await page.mouse.click(point.x, point.y);
			await expect(page).toHaveURL(href);
			// Time for a form post to leave, had the tap landed on a button.
			await page.waitForTimeout(250);
			await expect(page).toHaveURL(href);
		}

		expect(posts).toEqual([]);
		const bobs = seedDb().select().from(slots).where(eq(slots.ownerId, bob.id)).all();
		expect(bobs).toHaveLength(14);
		expect(bobs.filter((slot) => slot.status !== 'open' || slot.claimedBy !== null)).toEqual([]);
	});

	test('the Claim button is an ordinary button, a thumb tall, set apart from the name, the time and the note', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		seedSlot(bob, { note: 'with a note', startsAt: tomorrowAt(9) });
		seedSlot(bob, { startsAt: tomorrowAt(11) });
		await signIn(context, ana);
		await page.goto('/');

		const cards = page.getByRole('article');
		await expect(cards).toHaveCount(2);
		for (const one of await cards.all()) {
			const button = (await one.getByRole('button', { name: 'Claim' }).boundingBox())!;
			const whole = (await one.boundingBox())!;
			expect(button.height).toBeGreaterThanOrEqual(44);
			expect(button.height).toBeLessThan(48);
			// No wider than its word needs: nowhere near the width of the card.
			expect(button.width).toBeLessThan(96);
			expect(button.width).toBeLessThan(whole.width / 3);
			// Clear space above it, under the last line of text (the note, or the name and time).
			const above = (await one.locator('h3, p').last().boundingBox())!;
			expect(button.y - (above.y + above.height)).toBeGreaterThanOrEqual(12);
		}
	});

	test('a right-to-left name keeps the time after it on the card, as the page reads', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		// Teo in Arabic letters and Mira in Hebrew ones.
		const arabic = seedUser({ displayName: '\u062A\u064A\u0648' });
		const hebrew = seedUser({ displayName: '\u05DE\u05D9\u05E8\u05D4' });
		befriend(ana, arabic);
		befriend(ana, hebrew);
		const slots = [
			seedSlot(arabic, { note: 'written right to left, in Arabic', startsAt: tomorrowAt(18) }),
			seedSlot(hebrew, { note: 'written right to left, in Hebrew', startsAt: tomorrowAt(20) })
		];
		await signIn(context, ana);
		await page.goto('/');

		for (const [slot, owner] of [
			[slots[0], arabic],
			[slots[1], hebrew]
		] as const) {
			const link = card(page, slot.note!).getByRole('link');
			await expect(link).toHaveText(`${owner.displayName} ${range(slot)}`);
			const name = (await link.getByText(owner.displayName, { exact: true }).boundingBox())!;
			const time = (await link.getByText(range(slot), { exact: true }).boundingBox())!;
			// On one line, the time to the right of the name: the digits did not move before it.
			expect(Math.abs(time.y - name.y)).toBeLessThan(name.height / 2);
			expect(time.x).toBeGreaterThanOrEqual(name.x + name.width - 1);
		}
	});

	test('a name that is one long word wraps inside its card, wherever the card says it, and in the greeting', async ({
		page,
		context,
		browser
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		// As long as a name may be, in the widest letter there is.
		const wide = seedUser({ displayName: 'W'.repeat(40) });
		befriend(ana, wide);
		seedSlot(ana, { claimedBy: wide.id, startsAt: tomorrowAt(9) });
		seedSlot(ana, { releasedBy: wide.id, startsAt: tomorrowAt(11) });
		seedSlot(wide, { startsAt: tomorrowAt(13) });
		seedSlot(wide, { claimedBy: ana.id, startsAt: tomorrowAt(15) });
		seedSlot(wide, { status: 'cancelled', claimedBy: ana.id, startsAt: tomorrowAt(17) });
		await signIn(context, ana);
		await page.goto('/');

		await expect(page.getByRole('article')).toHaveCount(5);
		// The page does not scroll sideways, and nothing sticks out of a card.
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			)
		).toBe(0);
		expect(
			await page
				.getByRole('article')
				.evaluateAll((cards) => cards.map((card) => card.scrollWidth - card.clientWidth))
		).toEqual([0, 0, 0, 0, 0]);

		// The same name in the greeting, on that person's own feed: it wraps there too.
		const theirs = await browser.newContext({ timezoneId: 'UTC', viewport: page.viewportSize()! });
		await signIn(theirs, wide);
		const widePage = await theirs.newPage();
		await widePage.goto('/');
		await expect(widePage.getByRole('heading', { level: 1 })).toHaveText(`Hi, ${'W'.repeat(40)}`);
		expect(
			await widePage.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			)
		).toBe(0);
		await theirs.close();
	});
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('Claim on a card posts the form and lands on the slot page', async ({ page, context }) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		const slot = seedSlot(bob, { note: 'walking the dog' });
		await signIn(context, ana);
		await page.goto('/');

		await card(page, 'walking the dog').getByRole('button', { name: 'Claim' }).click();

		await expect(page).toHaveURL(`/slots/${slot.id}`);
		await expect(page.getByRole('heading', { level: 1 })).toContainText("It's yours — call Bob");
		expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: ana.id });
	});
});
