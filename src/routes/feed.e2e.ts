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
	return page.getByRole('article').filter({ has: page.getByText(`“${note}”`, { exact: true }) });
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
	await expect(bobs.getByRole('button', { name: 'Claim' })).toBeVisible();
	await expect(page.getByRole('article')).toHaveCount(1);
	await expect(page.getByText(NOBODY)).toHaveCount(0);
	await expect(page.getByText(NO_FRIENDS)).toHaveCount(0);
	// Nothing about Ana herself beyond her name is in the page, seen or unseen.
	const html = await page.content();
	expect(html).not.toContain(ana.inviteToken);
	expect(html).not.toContain('15550100');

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
	expect(await page.content()).not.toContain('Mira');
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
	const now = Date.now();
	// Seeded out of order. A day ahead is "tomorrow" at any time of day; an hour ahead may be
	// either side of midnight, so "Later today" is left to the unit tests.
	seedSlot(bob, { note: 'a day away', startsAt: now + 24 * HOUR_MS });
	seedSlot(bob, { note: 'under way', startsAt: now - 10 * MINUTE_MS });
	await signIn(context, ana);
	await page.goto('/');

	await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Now', 'Tomorrow']);
	await expect(section(page, 'Now').getByRole('article')).toHaveCount(1);
	await expect(section(page, 'Now').getByText('“under way”')).toBeVisible();
	await expect(section(page, 'Tomorrow').getByRole('article')).toHaveCount(1);
	await expect(section(page, 'Tomorrow').getByText('“a day away”')).toBeVisible();
});

test('with no friends yet, the feed explains and points to the invite link', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/');

	await expect(page.getByText(NO_FRIENDS)).toBeVisible();
	await expect(page.getByRole('link', { name: 'Share your invite link' })).toHaveAttribute(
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

test('the feed keeps up by itself: new slots appear, begun ones move to "Now", ended ones go', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	const first = seedSlot(bob, { note: 'first', startsAt: Date.now() + 24 * HOUR_MS });
	await signIn(context, ana);
	await page.clock.install();
	await page.goto('/');
	await hydrated(page);
	await expect(section(page, 'Tomorrow').getByText('“first”')).toBeVisible();
	let loads = 0;
	page.on('load', () => loads++);
	const requests: string[] = [];
	page.on('request', (request) => requests.push(new URL(request.url()).pathname));

	seedSlot(bob, { note: 'second', startsAt: Date.now() + 26 * HOUR_MS });
	// Not yet: the page asks every 30 seconds, not more often.
	await page.clock.fastForward(29_000);
	expect(requests).toEqual([]);
	await expect(page.getByRole('article')).toHaveCount(1);

	await page.clock.fastForward(1_000);
	await expect(card(page, 'second')).toBeVisible();

	// The first one begins...
	moveSlot(first, Date.now() - MINUTE_MS, Date.now() + HOUR_MS);
	await page.clock.fastForward(30_000);
	await expect(section(page, 'Now').getByText('“first”')).toBeVisible();

	// ...and ends.
	moveSlot(first, Date.now() - HOUR_MS, Date.now() - MINUTE_MS);
	await page.clock.fastForward(30_000);
	await expect(card(page, 'first')).toHaveCount(0);
	await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Tomorrow']);
	await expect(card(page, 'second')).toBeVisible();
	expect(loads).toBe(0);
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
