import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { slots, type Slot, type User } from '#lib/server/db/schema.ts';
import { cancelSlot, claimSlot } from '#lib/server/slots/index.ts';
import { dayLabel, formatTime, formatTimeRange } from '#lib/time.ts';
import { hydrated } from '../../../../e2e/hydration.ts';
import { befriend, seedDb, seedSlot, seedUser, signIn } from '../../../../e2e/seed.ts';

// The times on the page are in the browser's zone: pin it, so the expected text can be worked out.
test.use({ timezoneId: 'UTC' });

const HOUR_MS = 60 * 60 * 1000;
const GONE = "That one's gone";
const FEED_LINK = 'See who else is free';
const LOST = 'Someone got there a moment before you';

/** "18:00–19:00 today": a seeded slot starts in an hour, so the day is today or tomorrow. */
function rangeAndDay(slot: Slot): string {
	return `${formatTimeRange(slot.startsAt, slot.endsAt, 'UTC')} ${dayLabel(slot.startsAt, 'UTC', Date.now())}`;
}

/** "between 18:00 and 19:00 today" */
function betweenAndDay(slot: Slot): string {
	const day = dayLabel(slot.startsAt, 'UTC', Date.now());
	return `between ${formatTime(slot.startsAt, 'UTC')} and ${formatTime(slot.endsAt, 'UTC')} ${day}`;
}

function stored(slot: Slot): Slot {
	return seedDb().select().from(slots).where(eq(slots.id, slot.id)).get()!;
}

function title(page: Page) {
	return page.getByRole('heading', { level: 1 });
}

/**
 * Opens `path` with the page's clock stopped from before it loads: time on the page moves only
 * when the test calls `page.clock.fastForward`. So the page never refreshes by itself while the
 * test is busy, however slow the machine, and its 15-second timer starts at exactly zero.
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

/** A second person's browser, signed in and on `path`. Close its context when done. */
async function openAs(browser: Browser, user: User, path: string): Promise<Page> {
	const context = await browser.newContext({ timezoneId: 'UTC' });
	await signIn(context, user);
	const page = await context.newPage();
	await page.goto(path);
	return page;
}

/**
 * Posts one of the page's form actions with no page and no button, as a second tap or a script
 * would, and says where the action sends the sender next. (A form post that does not ask for
 * HTML gets the action's redirect as JSON.)
 */
async function postAction(
	request: APIRequestContext,
	path: string,
	origin: string
): Promise<string | undefined> {
	const response = await request.post(path, { form: {}, headers: { origin } });
	expect(response.status()).toBe(200);
	const result = (await response.json()) as { type: string; location?: string };
	return result.type === 'redirect' ? result.location : undefined;
}

test('a friend claims and sees the call buttons; the owner sees who is calling', async ({
	page,
	context,
	browser
}) => {
	// Ana's reach note is from before the phone number was the only contact detail: it is stored
	// still, and goes to nobody.
	const ana = seedUser({
		displayName: 'Ana',
		phone: '+15550100',
		reachNote: 'a-reach-note-nobody-is-sent'
	});
	const bob = seedUser({ displayName: 'Bob', phone: '+15550101' });
	befriend(ana, bob);
	const slot = seedSlot(ana, { note: 'walking the dog' });
	await signIn(context, bob);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);

	await expect(title(page)).toHaveText(`Ana is free ${rangeAndDay(slot)}`);
	// The note, in italics and without quotation marks.
	const note = page.getByText('walking the dog', { exact: true });
	await expect(note).toBeVisible();
	await expect(note).toHaveCSS('font-style', 'italic');
	// How to reach Ana is not in the page, seen or unseen, until the call is Bob's.
	expect(await page.content()).not.toContain('15550100');

	await page.getByRole('button', { name: 'Claim this call' }).click();

	await expect(title(page)).toHaveText(`It's yours — call Ana ${betweenAndDay(slot)}`);
	await expect(page).toHaveURL(`/slots/${slot.id}`);
	// Bob's own action: a screen reader hears the new title once, not a status line as well.
	await expect(page).toHaveTitle(`It's yours — call Ana ${betweenAndDay(slot)} · Catchup`);
	await expect(page.getByRole('status').filter({ hasText: "It's yours" })).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'WhatsApp', exact: true })).toHaveAttribute(
		'href',
		'https://wa.me/15550100'
	);
	await expect(page.getByRole('link', { name: 'Call', exact: true })).toHaveAttribute(
		'href',
		'tel:+15550100'
	);
	// The number is the whole of it: no line of Ana's own, and none standing in for a number.
	await expect(page.getByText('Ana says')).toHaveCount(0);
	await expect(page.getByText('the way you usually do')).toHaveCount(0);
	expect(await page.content()).not.toContain('a-reach-note-nobody-is-sent');
	await expect(page.getByText('walking the dog', { exact: true })).toBeVisible();
	expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: bob.id });

	const anaPage = await openAs(browser, ana, `/slots/${slot.id}`);
	await expect(title(anaPage)).toHaveText(`Bob will call you ${betweenAndDay(slot)}`);
	await expect(anaPage.getByRole('link', { name: 'WhatsApp', exact: true })).toHaveAttribute(
		'href',
		'https://wa.me/15550101'
	);
	await expect(anaPage.getByRole('link', { name: 'Call', exact: true })).toHaveAttribute(
		'href',
		'tel:+15550101'
	);
	await anaPage.context().close();
});

test('a third friend sees "Taken" without the name of who has it, and can change nothing', async ({
	page,
	context,
	baseURL
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100', reachNote: 'WhatsApp is best' });
	const bob = seedUser({ displayName: 'Bob', phone: '+15550101' });
	const niko = seedUser({ displayName: 'Niko' });
	befriend(ana, bob);
	befriend(ana, niko);
	const slot = seedSlot(ana, { claimedBy: bob.id });
	await signIn(context, niko);
	await page.goto(`/slots/${slot.id}`);

	await expect(title(page)).toHaveText('Taken');
	await expect(page.getByText(`Ana · ${rangeAndDay(slot)}`)).toBeVisible();
	await expect(page.getByRole('link', { name: FEED_LINK })).toHaveAttribute('href', '/');
	await expect(page.getByRole('button', { name: 'Claim this call' })).toHaveCount(0);
	// Not in the page's data either.
	const source = await page.content();
	expect(source).not.toContain('Bob');
	expect(source).not.toContain('15550100');
	expect(source).not.toContain('15550101');
	expect(source).not.toContain('WhatsApp');

	// A friend, but neither the holder nor the owner: giving back and cancelling are not his.
	for (const action of ['release', 'cancel', 'claim']) {
		expect(await postAction(page.request, `/slots/${slot.id}?/${action}`, baseURL!), action).toBe(
			action === 'claim' ? `/slots/${slot.id}?lost=1` : `/slots/${slot.id}`
		);
	}
	expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: bob.id, releasedBy: null });
});

test('the friend who taps a moment too late gets the kind message, not an error', async ({
	page,
	context,
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob' });
	const niko = seedUser({ displayName: 'Niko' });
	befriend(ana, bob);
	befriend(ana, niko);
	const slot = seedSlot(ana);
	await signIn(context, niko);
	// Stopped, so Niko's page cannot learn of Bob's claim by refreshing before Niko taps.
	await openWithClockStopped(page, `/slots/${slot.id}`);
	const bobPage = await openAs(browser, bob, `/slots/${slot.id}`);

	// Both have the button in front of them. Bob is first.
	await expect(page.getByRole('button', { name: 'Claim this call' })).toBeVisible();
	await bobPage.getByRole('button', { name: 'Claim this call' }).click();
	await expect(title(bobPage)).toContainText("It's yours");
	await bobPage.context().close();

	await page.getByRole('button', { name: 'Claim this call' }).click();

	await expect(title(page)).toHaveText(LOST);
	await expect(page).toHaveURL(`/slots/${slot.id}?lost=1`);
	await expect(page.getByRole('link', { name: FEED_LINK })).toHaveAttribute('href', '/');
	await expect(page.getByRole('button', { name: 'Claim this call' })).toHaveCount(0);
	const source = await page.content();
	expect(source).not.toContain('Bob');
	expect(source).not.toContain('15550100');
	expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: bob.id });

	// Opened again later, it is simply taken.
	await page.goto(`/slots/${slot.id}`);
	await expect(title(page)).toHaveText('Taken');
});

test('with no phone number to go by, the claimer and the owner are each told to message the other as usual', async ({
	page,
	context,
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	// A reach note stored from before the phone number was the only contact detail.
	const mira = seedUser({ displayName: 'Mira', reachNote: 'a-reach-note-nobody-is-sent' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	befriend(mira, bob);
	const bare = seedSlot(ana, { claimedBy: bob.id });
	const noteOnly = seedSlot(mira, { claimedBy: bob.id });
	await signIn(context, bob);

	await page.goto(`/slots/${bare.id}`);
	await expect(title(page)).toHaveText(`It's yours — call Ana ${betweenAndDay(bare)}`);
	await expect(page.getByText('Message Ana the way you usually do')).toBeVisible();
	await expect(page.getByRole('link', { name: 'WhatsApp', exact: true })).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Call', exact: true })).toHaveCount(0);

	// An old note is no way to reach anyone any more: the same line, and the note is not sent.
	await page.goto(`/slots/${noteOnly.id}`);
	await expect(page.getByText('Message Mira the way you usually do')).toBeVisible();
	await expect(page.getByRole('link', { name: 'WhatsApp', exact: true })).toHaveCount(0);
	expect(await page.content()).not.toContain('a-reach-note-nobody-is-sent');

	// The owner, of the friend who will call.
	const anaPage = await openAs(browser, ana, `/slots/${bare.id}`);
	await expect(title(anaPage)).toHaveText(`Bob will call you ${betweenAndDay(bare)}`);
	await expect(anaPage.getByText('Message Bob the way you usually do')).toBeVisible();
	await expect(anaPage.getByRole('link', { name: 'WhatsApp', exact: true })).toHaveCount(0);
	await anaPage.context().close();
});

test('the owner cancels after a confirm, and the friend who had it sees "had to cancel"', async ({
	page,
	context,
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob', phone: '+15550101' });
	const niko = seedUser({ displayName: 'Niko' });
	befriend(ana, bob);
	befriend(ana, niko);
	const slot = seedSlot(ana, { claimedBy: bob.id });
	await signIn(context, ana);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);

	await expect(page.getByRole('button', { name: 'Yes, cancel it' })).toBeHidden();
	await page.getByText('Cancel', { exact: true }).click();
	await expect(
		page.getByText('Cancel this one? Bob will see that you had to cancel.')
	).toBeVisible();
	// Nothing happens until the confirm.
	expect(stored(slot).status).toBe('claimed');

	await page.getByRole('button', { name: 'Yes, cancel it' }).click();

	await expect(title(page)).toHaveText('Cancelled');
	await expect(page.getByText("Your friends won't see it any more.")).toBeVisible();
	await expect(page.getByRole('link', { name: FEED_LINK })).toHaveAttribute('href', '/');
	expect(stored(slot)).toMatchObject({ status: 'cancelled', claimedBy: bob.id });

	const bobPage = await openAs(browser, bob, `/slots/${slot.id}`);
	await expect(title(bobPage)).toHaveText('Ana had to cancel this one');
	await expect(bobPage.getByText(rangeAndDay(slot))).toBeVisible();
	await expect(bobPage.getByRole('link', { name: FEED_LINK })).toHaveAttribute('href', '/');
	// The call is off, and so is the way to reach Ana.
	expect(await bobPage.content()).not.toContain('15550100');
	await bobPage.context().close();

	// For every other friend it is gone like any other.
	const nikoPage = await openAs(browser, niko, `/slots/${slot.id}`);
	await expect(title(nikoPage)).toHaveText(GONE);
	await nikoPage.context().close();
});

test('"Can\'t make it" gives the call back after a confirm, and the owner sees who did', async ({
	page,
	context,
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	const slot = seedSlot(ana, { claimedBy: bob.id });
	await signIn(context, bob);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);

	await page.getByText("Can't make it", { exact: true }).click();
	await expect(
		page.getByText(
			"Give this call back? It opens again for Ana's other friends, and Ana sees that you can't make it."
		)
	).toBeVisible();
	expect(stored(slot).status).toBe('claimed');

	await page.getByRole('button', { name: 'Yes, give it back' }).click();

	await expect(
		page.getByRole('status').filter({ hasText: "You gave it back. Ana sees it's open again." })
	).toBeVisible();
	await expect(title(page)).toHaveText(`Ana is free ${rangeAndDay(slot)}`);
	await expect(page.getByRole('button', { name: 'Claim this call' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'WhatsApp', exact: true })).toHaveCount(0);
	expect(stored(slot)).toMatchObject({ status: 'open', claimedBy: null, releasedBy: bob.id });

	// Loaded afresh, the page no longer carries how to reach Ana at all.
	await page.reload();
	await expect(title(page)).toHaveText(`Ana is free ${rangeAndDay(slot)}`);
	expect(await page.content()).not.toContain('15550100');

	const anaPage = await openAs(browser, ana, `/slots/${slot.id}`);
	await expect(title(anaPage)).toHaveText(`You're free ${rangeAndDay(slot)}`);
	await expect(anaPage.getByText("Bob can't make it — open again")).toBeVisible();
	await expect(anaPage.getByText('Open to your friends')).toBeVisible();
	await anaPage.context().close();
});

test('an ended slot, an unknown one and a stranger’s all show the same neutral page', async ({
	page,
	context,
	browser,
	baseURL
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob' });
	const teo = seedUser({ displayName: 'Teo' });
	befriend(ana, bob);
	const live = seedSlot(ana, { note: 'walking the dog' });
	const ended = seedSlot(ana, {
		startsAt: Date.now() - 2 * HOUR_MS,
		endsAt: Date.now() - HOUR_MS
	});

	// Teo is not Ana's friend.
	await signIn(context, teo);
	await page.goto(`/slots/${live.id}`);
	await expect(title(page)).toHaveText(GONE);
	await expect(page.getByRole('link', { name: FEED_LINK })).toHaveAttribute('href', '/');
	const strangers = await page.getByRole('main').innerText();
	const source = await page.content();
	expect(source).not.toContain('Ana');
	expect(source).not.toContain('walking the dog');

	await page.goto('/slots/no-such-slot');
	expect(await page.getByRole('main').innerText()).toBe(strangers);

	// Typing a flag onto the address tells nothing either.
	await page.goto(`/slots/${live.id}?lost=1`);
	expect(await page.getByRole('main').innerText()).toBe(strangers);

	// Posting the claim without the button: the same answer as for a slot that is not there.
	expect(await postAction(page.request, `/slots/${live.id}?/claim`, baseURL!)).toBe(
		`/slots/${live.id}`
	);
	expect(await postAction(page.request, '/slots/no-such-slot?/claim', baseURL!)).toBe(
		'/slots/no-such-slot'
	);
	expect(stored(live)).toMatchObject({ status: 'open', claimedBy: null });

	// Bob is a friend, but that one is over.
	const bobPage = await openAs(browser, bob, `/slots/${ended.id}`);
	expect(await bobPage.getByRole('main').innerText()).toBe(strangers);
	await bobPage.context().close();
});

test('a signed-out visitor is sent to the welcome page, and can change nothing', async ({
	page,
	request,
	baseURL
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	const open = seedSlot(ana);
	const claimed = seedSlot(ana, { startsAt: Date.now() + 3 * HOUR_MS, claimedBy: bob.id });

	await page.goto(`/slots/${open.id}`);
	await expect(page).toHaveURL('/welcome');

	for (const [slot, action] of [
		[open, 'claim'],
		[open, 'cancel'],
		[claimed, 'release'],
		[claimed, 'cancel']
	] as const) {
		expect(await postAction(request, `/slots/${slot.id}?/${action}`, baseURL!), action).toBe(
			'/welcome'
		);
	}
	expect(stored(open)).toMatchObject({ status: 'open', claimedBy: null });
	expect(stored(claimed)).toMatchObject({ status: 'claimed', claimedBy: bob.id });
});

test.describe('staying fresh', () => {
	/** Lets the test say whether the page is on screen, as a phone does when the app is left. */
	async function controlVisibility(page: Page): Promise<(visible: boolean) => Promise<void>> {
		await page.addInitScript(() => {
			let state: DocumentVisibilityState = 'visible';
			Object.defineProperty(document, 'visibilityState', { get: () => state });
			Object.assign(window, {
				setVisibilityForTest: (next: DocumentVisibilityState) => {
					state = next;
					document.dispatchEvent(new Event('visibilitychange'));
				}
			});
		});
		return (visible) =>
			page.evaluate(
				(next) =>
					(
						window as unknown as { setVisibilityForTest: (next: string) => void }
					).setVisibilityForTest(next),
				visible ? 'visible' : 'hidden'
			);
	}

	test('the owner sees a claim arrive within 15 seconds, without reloading', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob', phone: '+15550101' });
		befriend(ana, bob);
		const slot = seedSlot(ana);
		await signIn(context, ana);
		await openWithClockStopped(page, `/slots/${slot.id}`);
		await expect(page.getByText('Open to your friends')).toBeVisible();
		let loads = 0;
		page.on('load', () => loads++);
		const requests: string[] = [];
		page.on('request', (request) => requests.push(new URL(request.url()).pathname));

		expect(claimSlot(seedDb(), slot.id, bob.id, Date.now()).ok).toBe(true);
		// Not yet: the page asks every 15 seconds, not more often.
		await page.clock.fastForward(14_999);
		expect(requests).toEqual([]);
		await expect(page.getByText('Open to your friends')).toBeVisible();

		await page.clock.fastForward(1);

		await expect(title(page)).toHaveText(`Bob will call you ${betweenAndDay(slot)}`);
		// Nobody navigated, so nothing announces the new title: the status region says it instead.
		await expect(
			page.getByRole('status').filter({ hasText: `Bob will call you ${betweenAndDay(slot)}` })
		).toHaveCount(1);
		await expect(page.getByRole('link', { name: 'WhatsApp', exact: true })).toHaveAttribute(
			'href',
			'https://wa.me/15550101'
		);
		expect(loads).toBe(0);
	});

	test('a page that is not on screen asks nothing, and catches up at once when it is back', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		const slot = seedSlot(ana);
		await signIn(context, ana);
		const setVisible = await controlVisibility(page);
		await openWithClockStopped(page, `/slots/${slot.id}`);
		await expect(page.getByText('Open to your friends')).toBeVisible();
		const requests: string[] = [];
		page.on('request', (request) => requests.push(new URL(request.url()).pathname));

		await setVisible(false);
		expect(claimSlot(seedDb(), slot.id, bob.id, Date.now()).ok).toBe(true);
		await page.clock.fastForward(15_000);
		await page.clock.fastForward(15_000);
		await expect(page.getByText('Open to your friends')).toBeVisible();
		expect(requests).toEqual([]);

		await setVisible(true);

		await expect(title(page)).toHaveText(`Bob will call you ${betweenAndDay(slot)}`);
	});

	test('coming back to the window brings the news at once, without waiting for the timer', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		const slot = seedSlot(ana);
		await signIn(context, ana);
		await openWithClockStopped(page, `/slots/${slot.id}`);
		await expect(page.getByText('Open to your friends')).toBeVisible();
		const requests: string[] = [];
		page.on('request', (request) => requests.push(new URL(request.url()).pathname));

		expect(claimSlot(seedDb(), slot.id, bob.id, Date.now()).ok).toBe(true);
		// What a browser fires when its window is clicked back into: often both, one refresh.
		await page.evaluate(() => {
			window.dispatchEvent(new Event('focus'));
			window.dispatchEvent(new Event('pageshow'));
		});

		await expect(title(page)).toHaveText(`Bob will call you ${betweenAndDay(slot)}`);
		expect(requests.filter((path) => path === '/health')).toHaveLength(1);
	});

	test('losing the connection leaves the call buttons on screen', async ({ page, context }) => {
		const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		const slot = seedSlot(ana, { claimedBy: bob.id });
		await signIn(context, bob);
		await openWithClockStopped(page, `/slots/${slot.id}`);
		const whatsApp = page.getByRole('link', { name: 'WhatsApp', exact: true });
		await expect(whatsApp).toBeVisible();
		let loads = 0;
		page.on('load', () => loads++);

		// Two turns of the refresh with no network: each one's request fails.
		await context.setOffline(true);
		for (let turn = 0; turn < 2; turn++) {
			const failed = page.waitForEvent('requestfailed');
			await page.clock.fastForward(15_000);
			await failed;
			// Time for whatever the page does about a failed request.
			await page.waitForTimeout(500);
			await expect(page).toHaveURL(`/slots/${slot.id}`);
			await expect(whatsApp).toBeVisible();
		}
		expect(loads).toBe(0);

		// Back online, the next turn brings the news.
		await context.setOffline(false);
		expect(cancelSlot(seedDb(), slot.id, ana.id, Date.now()).ok).toBe(true);
		await page.clock.fastForward(15_000);

		await expect(title(page)).toHaveText('Ana had to cancel this one');
		await expect(
			page.getByRole('status').filter({ hasText: 'Ana had to cancel this one' })
		).toHaveCount(1);
		await expect(whatsApp).toHaveCount(0);
		expect(loads).toBe(0);
	});
});

test('a claim tapped while offline says so and can be tapped again', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	const slot = seedSlot(ana);
	await signIn(context, bob);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);
	const claim = page.getByRole('button', { name: 'Claim this call' });

	await context.setOffline(true);
	await claim.click();

	await expect(
		page.getByRole('status').filter({
			hasText: "You're offline, so the call isn't yours yet. Tap again in a moment."
		})
	).toBeVisible();
	await expect(claim).toBeEnabled();
	expect(stored(slot).status).toBe('open');

	await context.setOffline(false);
	await claim.click();

	await expect(title(page)).toContainText("It's yours — call Ana");
	expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: bob.id });
});

test('a confirm tapped while offline keeps the call buttons, says so, and works when back', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	const slot = seedSlot(ana, { claimedBy: bob.id });
	await signIn(context, bob);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);
	const whatsApp = page.getByRole('link', { name: 'WhatsApp', exact: true });
	const giveBack = page.getByRole('button', { name: 'Yes, give it back' });
	await page.getByText("Can't make it", { exact: true }).click();

	await context.setOffline(true);
	await giveBack.click();

	await expect(
		page.getByRole('status').filter({
			hasText: "You're offline, so nothing was changed. Tap again in a moment."
		})
	).toBeVisible();
	// Still the same page: the way to start the call is not lost to an error page.
	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(whatsApp).toBeVisible();
	await expect(giveBack).toBeEnabled();
	expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: bob.id });

	await context.setOffline(false);
	await giveBack.click();

	await expect(page.getByRole('status').filter({ hasText: 'You gave it back.' })).toBeVisible();
	expect(stored(slot)).toMatchObject({ status: 'open', claimedBy: null, releasedBy: bob.id });
});

test('a claim the server refuses before the action runs shows the server’s reason', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	const slot = seedSlot(ana);
	await signIn(context, bob);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);
	// What SvelteKit answers when the Origin header is not the site's own.
	await page.route(
		(url) => url.search.startsWith('?/claim'),
		(route) =>
			route.fulfill({
				status: 403,
				contentType: 'application/json',
				body: JSON.stringify({ message: 'Cross-site POST form submissions are forbidden' })
			})
	);

	await page.getByRole('button', { name: 'Claim this call' }).click();

	await expect(
		page.getByRole('status').filter({
			hasText: "Cross-site POST form submissions are forbidden, so the call isn't yours yet."
		})
	).toBeVisible();
	await expect(page.getByRole('button', { name: 'Claim this call' })).toBeEnabled();
	expect(stored(slot).status).toBe('open');
});

test('the confirm button is off while its post is under way, so a double tap is one post', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	const slot = seedSlot(ana, { claimedBy: bob.id });
	await signIn(context, bob);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);
	let posts = 0;
	let letThrough: () => void = () => {};
	const held = new Promise<void>((resolve) => (letThrough = resolve));
	await page.route(
		(url) => url.search.startsWith('?/release'),
		async (route) => {
			posts++;
			await held;
			await route.continue();
		}
	);
	const giveBack = page.getByRole('button', { name: 'Yes, give it back' });
	await page.getByText("Can't make it", { exact: true }).click();

	await giveBack.click();
	await expect(giveBack).toBeDisabled();
	// The second tap of a double tap lands on a button that is off.
	await giveBack.click({ force: true });
	letThrough();

	// With two posts the second would answer without the acknowledgement and win.
	await expect(
		page.getByRole('status').filter({ hasText: "You gave it back. Ana sees it's open again." })
	).toBeVisible();
	await expect(page).toHaveURL(`/slots/${slot.id}?released=1`);
	expect(posts).toBe(1);
});

test('an owner whose page still shows the slot as open does not cancel a call claimed meanwhile', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob', phone: '+15550101' });
	befriend(ana, bob);
	const slot = seedSlot(ana);
	await signIn(context, ana);
	// Stopped, so the page cannot learn of the claim by refreshing: the tab stays stale.
	await openWithClockStopped(page, `/slots/${slot.id}`);
	await expect(page.getByText('Open to your friends')).toBeVisible();
	expect(claimSlot(seedDb(), slot.id, bob.id, Date.now()).ok).toBe(true);

	await page.getByText('Cancel', { exact: true }).click();
	await expect(page.getByText('Cancel this one? Your friends will stop seeing it.')).toBeVisible();
	await page.getByRole('button', { name: 'Yes, cancel it' }).click();

	// Not cancelled: the warning was for a slot nobody had taken.
	await expect(title(page)).toHaveText(`Bob will call you ${betweenAndDay(slot)}`);
	await expect(
		page.getByRole('status').filter({
			hasText: 'Bob just claimed this — cancel again if you still need to'
		})
	).toBeVisible();
	await expect(page).toHaveURL(`/slots/${slot.id}?claimed=1`);
	expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: bob.id });

	// From here the warning says what cancelling does, and confirming it cancels.
	await expect(page.getByRole('button', { name: 'Yes, cancel it' })).toBeHidden();
	await page.getByText('Cancel', { exact: true }).click();
	await expect(
		page.getByText('Cancel this one? Bob will see that you had to cancel.')
	).toBeVisible();
	await page.getByRole('button', { name: 'Yes, cancel it' }).click();

	await expect(title(page)).toHaveText('Cancelled');
	expect(stored(slot)).toMatchObject({ status: 'cancelled', claimedBy: bob.id });
});

test('what one slot page remembers does not move on to the next slot', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const first = seedSlot(ana, { note: 'first' });
	const second = seedSlot(ana, { note: 'second', startsAt: Date.now() + 3 * HOUR_MS });
	await signIn(context, ana);
	await page.goto(`/slots/${first.id}`);
	await hydrated(page);
	await page.getByText('Cancel', { exact: true }).click();
	await expect(page.getByRole('button', { name: 'Yes, cancel it' })).toBeVisible();
	let loads = 0;
	page.on('load', () => loads++);

	// Followed inside the app, as from the feed or a notification: the same view, another slot.
	await page.evaluate((href) => {
		const link = Object.assign(document.createElement('a'), { href, textContent: 'next' });
		document.body.append(link);
		link.click();
	}, `/slots/${second.id}`);

	await expect(page.getByText('second', { exact: true })).toBeVisible();
	expect(loads).toBe(0);
	// An open confirm here would cancel the second slot on one tap.
	await expect(page.getByRole('button', { name: 'Yes, cancel it' })).toBeHidden();
});

test.describe('on a 375 px phone', () => {
	test.use({ viewport: { width: 375, height: 740 } });

	/** What sticks out past the right edge of the screen, if anything. */
	function overflowing(page: Page): Promise<string[]> {
		return page.evaluate(() => {
			const sticking = [...document.querySelectorAll('main *')]
				.filter((element) => element.getBoundingClientRect().right > window.innerWidth + 0.5)
				.map((element) => `${element.tagName.toLowerCase()}: ${element.textContent?.trim()}`);
			if (document.documentElement.scrollWidth > window.innerWidth)
				sticking.push('the page scrolls');
			return sticking;
		});
	}

	test('names and notes of the greatest length, with no spaces, stay inside the page', async ({
		page,
		context,
		browser
	}) => {
		// 40 characters is the longest name; 80 the longest note.
		const longAna = `Ana${'a'.repeat(37)}`;
		const longBob = `Bob${'b'.repeat(37)}`;
		const ana = seedUser({ displayName: longAna, phone: '+15550100' });
		const bob = seedUser({ displayName: longBob, phone: '+15550101' });
		const niko = seedUser({ displayName: 'Niko' });
		befriend(ana, bob);
		befriend(ana, niko);
		const open = seedSlot(ana, { note: 'n'.repeat(80) });
		const claimed = seedSlot(ana, {
			note: 'n'.repeat(80),
			startsAt: Date.now() + 3 * HOUR_MS,
			claimedBy: bob.id
		});
		const cancelled = seedSlot(ana, {
			startsAt: Date.now() + 6 * HOUR_MS,
			claimedBy: bob.id,
			status: 'cancelled'
		});
		await signIn(context, bob);

		await page.goto(`/slots/${open.id}`);
		await expect(title(page)).toContainText(`${longAna} is free`);
		expect(await overflowing(page)).toEqual([]);

		// The claimer's page, with the confirm open: its warning names the owner twice.
		await page.goto(`/slots/${claimed.id}`);
		await page.getByText("Can't make it", { exact: true }).click();
		await expect(page.getByText('Give this call back?')).toBeVisible();
		expect(await overflowing(page)).toEqual([]);

		await page.goto(`/slots/${cancelled.id}`);
		await expect(title(page)).toContainText('had to cancel this one');
		expect(await overflowing(page)).toEqual([]);

		// The owner's page, with the claimer's long name in the heading and in the warning.
		const anaPage = await openAs(browser, ana, `/slots/${claimed.id}`);
		await anaPage.getByText('Cancel', { exact: true }).click();
		await expect(anaPage.getByText('Cancel this one?')).toBeVisible();
		expect(await overflowing(anaPage)).toEqual([]);
		await anaPage.context().close();

		// "Taken", with the owner's long name in the line under it.
		const nikoPage = await openAs(browser, niko, `/slots/${claimed.id}`);
		await expect(title(nikoPage)).toHaveText('Taken');
		expect(await overflowing(nikoPage)).toEqual([]);
		await nikoPage.context().close();
	});
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('claiming posts the form and comes back to the call buttons', async ({
		page,
		context,
		baseURL
	}) => {
		const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		const slot = seedSlot(ana);
		await signIn(context, bob);
		await page.goto(`/slots/${slot.id}`);

		await page.getByRole('button', { name: 'Claim this call' }).click();

		await expect(title(page)).toHaveText(`It's yours — call Ana ${betweenAndDay(slot)}`);
		// A redirect after the post: reloading this address cannot post the claim again.
		await expect(page).toHaveURL(`/slots/${slot.id}`);
		await expect(page.getByRole('link', { name: 'WhatsApp', exact: true })).toHaveAttribute(
			'href',
			'https://wa.me/15550100'
		);
		expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: bob.id });

		// The second tap of a double tap arrives when the slot is already theirs: same page.
		expect(await postAction(page.request, `/slots/${slot.id}?/claim`, baseURL!)).toBe(
			`/slots/${slot.id}`
		);
		expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: bob.id });
	});

	test('the friend who was too late gets the kind message', async ({ page, context }) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		const niko = seedUser({ displayName: 'Niko' });
		befriend(ana, bob);
		befriend(ana, niko);
		const slot = seedSlot(ana);
		await signIn(context, niko);
		await page.goto(`/slots/${slot.id}`);
		expect(claimSlot(seedDb(), slot.id, bob.id, Date.now()).ok).toBe(true);

		await page.getByRole('button', { name: 'Claim this call' }).click();

		await expect(title(page)).toHaveText(LOST);
		await expect(page).toHaveURL(`/slots/${slot.id}?lost=1`);
		await expect(page.getByRole('link', { name: FEED_LINK })).toBeVisible();
	});

	test('giving a call back and cancelling a slot work through their confirm steps', async ({
		page,
		context,
		browser,
		baseURL
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		const slot = seedSlot(ana, { claimedBy: bob.id });
		await signIn(context, bob);
		await page.goto(`/slots/${slot.id}`);

		await page.getByText("Can't make it", { exact: true }).click();
		await page.getByRole('button', { name: 'Yes, give it back' }).click();

		await expect(page.getByRole('status').filter({ hasText: 'You gave it back.' })).toBeVisible();
		await expect(page).toHaveURL(`/slots/${slot.id}?released=1`);
		expect(stored(slot)).toMatchObject({ status: 'open', claimedBy: null, releasedBy: bob.id });

		// A second "give it back" (the double tap) finds nothing to give back: the page, no error.
		expect(await postAction(page.request, `/slots/${slot.id}?/release`, baseURL!)).toBe(
			`/slots/${slot.id}`
		);

		const anaPage = await openAs(browser, ana, `/slots/${slot.id}`);
		await anaPage.getByText('Cancel', { exact: true }).click();
		await anaPage.getByRole('button', { name: 'Yes, cancel it' }).click();

		await expect(title(anaPage)).toHaveText('Cancelled');
		await expect(anaPage).toHaveURL(`/slots/${slot.id}?cancelled=1`);
		expect(stored(slot).status).toBe('cancelled');
		await anaPage.context().close();
	});

	test('a stale owner page cannot cancel a call that was claimed meanwhile', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		const slot = seedSlot(ana);
		await signIn(context, ana);
		await page.goto(`/slots/${slot.id}`);
		// Without scripts nothing refreshes the page: it can be any age when the owner taps.
		expect(claimSlot(seedDb(), slot.id, bob.id, Date.now()).ok).toBe(true);

		await page.getByText('Cancel', { exact: true }).click();
		await page.getByRole('button', { name: 'Yes, cancel it' }).click();

		await expect(title(page)).toHaveText(`Bob will call you ${betweenAndDay(slot)}`);
		await expect(
			page.getByRole('status').filter({ hasText: 'Bob just claimed this' })
		).toBeVisible();
		expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: bob.id });

		await page.getByText('Cancel', { exact: true }).click();
		await page.getByRole('button', { name: 'Yes, cancel it' }).click();

		await expect(title(page)).toHaveText('Cancelled');
		expect(stored(slot).status).toBe('cancelled');
	});
});
