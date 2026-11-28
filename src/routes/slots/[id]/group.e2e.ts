import { expect, test, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { users, type Slot, type User } from '#lib/server/db/schema.ts';
import { removeFriendship } from '#lib/server/friends/index.ts';
import {
	claimSlot,
	closeToMutuals,
	joinSlot,
	leaveSlot,
	releaseSlot
} from '#lib/server/slots/index.ts';
import { joinersOf } from '#lib/server/slots/seats.ts';
import { hydrated } from '../../../../e2e/hydration.ts';
import { befriend, seedDb, seedSlot, seedUser, signIn } from '../../../../e2e/seed.ts';
import {
	betweenAndDay,
	openAs,
	openWithClockStopped,
	overflowing,
	postAction,
	rangeAndDay,
	stored,
	title,
	tomorrowAt
} from './slot-test-helpers.ts';

// A claimed call that its two people open to the friends they both have: opening, closing,
// joining, leaving, and who starts the call.
//
// No person here ever has a push subscription (see `e2e/push.ts`): the server under test sends
// for real, and these people have friends and slots.

// The times on the page are in the browser's zone: pin it, so the expected text can be worked out.
test.use({ timezoneId: 'UTC' });

const FEED_LINK = 'See who else is free';
const OPEN_IT = 'Let mutual friends join';
const OPENED = 'Open to mutual friends';
const CLOSE = 'Close it again';
const NUMBERS = 'On WhatsApp, everyone on the call sees your number.';
const FULL = 'This one filled up a moment ago';

/** Ana, who posts the slots here, and Bob, her friend who claims them. */
function anaAndBob(): { ana: User; bob: User } {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob', phone: '+15550101' });
	befriend(ana, bob);
	return { ana, bob };
}

/** A friend of both Ana and Bob: someone who may join a call of theirs. */
function mutualFriend(ana: User, bob: User, displayName: string, phone?: string): User {
	const friend = seedUser({ displayName, phone });
	befriend(ana, friend);
	befriend(bob, friend);
	return friend;
}

/** Ana's slot tomorrow from 18:00 to 19:00, held by Bob. */
function seedCall(ana: User, bob: User, input: Parameters<typeof seedSlot>[1] = {}): Slot {
	return seedSlot(ana, { startsAt: tomorrowAt(18), claimedBy: bob.id, ...input });
}

/** The names of the friends who joined, in the order they did. */
function joined(slot: Slot): string[] {
	return joinersOf(seedDb(), slot.id).map((joiner) => joiner.name);
}

/**
 * The line on screen that says a call is open to mutual friends. Not the status region, which
 * holds the same words for a screen reader straight after the viewer opened the call.
 */
function openedLine(page: Page) {
	return page.locator('p:not([role="status"])').filter({ hasText: OPENED });
}

function status(page: Page, text: string) {
	return page.getByRole('status').filter({ hasText: text });
}

test('the owner opens a call after a confirm, a mutual friend joins, and both see her name and who starts', async ({
	page,
	context,
	browser
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira', '+15550102');
	// Teo is a friend of both too, but not of Mira.
	const teo = mutualFriend(ana, bob, 'Teo', '+15550103');
	const slot = seedCall(ana, bob, { note: 'walking the dog' });
	await signIn(context, ana);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);

	// Behind a confirm that says who will see it and that Bob is told.
	await expect(page.getByRole('button', { name: 'Yes, open it' })).toBeHidden();
	await page.getByText(OPEN_IT, { exact: true }).click();
	await expect(
		page.getByText('Friends you and Bob both have will see this and can join. Bob is told.')
	).toBeVisible();
	expect(stored(slot).openedAt).toBeNull();

	await page.getByRole('button', { name: 'Yes, open it' }).click();

	// Open, and still the call between the two of them. Nothing is said of nobody having joined.
	await expect(openedLine(page)).toBeVisible();
	await expect(page.getByRole('button', { name: CLOSE })).toBeVisible();
	await expect(page.getByText(OPEN_IT, { exact: true })).toHaveCount(0);
	await expect(title(page)).toHaveText(`Bob will call you ${betweenAndDay(slot)}`);
	await expect(page).toHaveURL(`/slots/${slot.id}`);
	expect(await page.getByRole('main').innerText()).not.toMatch(/nobody|no one|yet|\b0\b/i);
	expect(stored(slot).openedAt).not.toBeNull();
	// Her own tap changed neither the heading nor the title, so a screen reader is told what did
	// change through the status region: the line that is now on screen.
	await expect(status(page, OPENED)).toHaveCount(1);

	// Bob sees the same line on his page, and may close it too.
	const bobPage = await openAs(browser, bob, `/slots/${slot.id}`);
	await expect(title(bobPage)).toHaveText(`It's yours — call Ana ${betweenAndDay(slot)}`);
	await expect(openedLine(bobPage)).toBeVisible();
	await expect(bobPage.getByRole('button', { name: CLOSE })).toBeVisible();
	// He opened the page, he did not open the call: nothing is announced beyond the title.
	await expect(status(bobPage, OPENED)).toHaveCount(0);

	// Mira is a friend of both: who is catching up, who will call, and the one caveat.
	const miraPage = await openAs(browser, mira, `/slots/${slot.id}`);
	await expect(title(miraPage)).toHaveText(`Ana and Bob are catching up ${rangeAndDay(slot)}`);
	await expect(miraPage.getByText('walking the dog', { exact: true })).toBeVisible();
	await expect(miraPage.getByText('Ana will call you.', { exact: true })).toBeVisible();
	await expect(miraPage.getByText(NUMBERS, { exact: true })).toBeVisible();
	// Nobody has joined, and nothing says so.
	await expect(miraPage.getByText(/^With /)).toHaveCount(0);
	// She is not on the call yet: how to reach the two is not in her page, seen or unseen.
	const before = await miraPage.content();
	expect(before).not.toContain('15550100');
	expect(before).not.toContain('15550101');

	await miraPage.getByRole('button', { name: 'Join', exact: true }).click();

	await expect(title(miraPage)).toHaveText(`You're in — Ana will call you ${betweenAndDay(slot)}`);
	await expect(miraPage).toHaveURL(`/slots/${slot.id}`);
	await expect(miraPage.getByRole('link', { name: 'WhatsApp Ana' })).toHaveAttribute(
		'href',
		'https://wa.me/15550100'
	);
	await expect(miraPage.getByRole('link', { name: 'Call Bob' })).toHaveAttribute(
		'href',
		'tel:+15550101'
	);
	expect(joined(slot)).toEqual(['Mira']);

	// Ana now starts the call: Bob's number is the big button, and Mira is on the list.
	await page.reload();
	await expect(title(page)).toHaveText(`You start the call ${betweenAndDay(slot)}`);
	await expect(page.getByText('Call Bob, then add the others.', { exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'WhatsApp Bob', exact: true })).toHaveAttribute(
		'href',
		'https://wa.me/15550101'
	);
	// Every button on the page says whose it is: Bob's big ones as much as the ones on the list.
	expect(
		await page
			.getByRole('main')
			.getByRole('link')
			.evaluateAll((links) => links.map((link) => link.getAttribute('aria-label')))
	).toEqual(['WhatsApp Bob', 'Call Bob', 'WhatsApp Mira', 'Call Mira']);
	await expect(page.getByRole('link', { name: 'WhatsApp Mira' })).toHaveAttribute(
		'href',
		'https://wa.me/15550102'
	);
	// Still open to others, and no longer to be closed: someone is in.
	await expect(openedLine(page)).toBeVisible();
	await expect(page.getByRole('button', { name: CLOSE })).toHaveCount(0);

	// Bob no longer calls: he reads what Mira reads, and sees her name.
	await bobPage.reload();
	await expect(title(bobPage)).toHaveText(`You're in — Ana will call you ${betweenAndDay(slot)}`);
	await expect(bobPage.getByRole('link', { name: 'WhatsApp Ana' })).toBeVisible();
	await expect(bobPage.getByRole('link', { name: 'WhatsApp Mira' })).toBeVisible();
	await expect(bobPage.getByRole('button', { name: CLOSE })).toHaveCount(0);
	await bobPage.context().close();

	// Teo joins too. Mira sees his name, and no way to reach him: they are not friends.
	expect(joinSlot(seedDb(), slot.id, teo.id, Date.now()).ok).toBe(true);
	await miraPage.reload();
	await expect(miraPage.getByRole('listitem').filter({ hasText: 'Teo' })).toBeVisible();
	await expect(miraPage.getByRole('link', { name: 'WhatsApp Teo' })).toHaveCount(0);
	await expect(miraPage.getByRole('link', { name: 'Call Teo' })).toHaveCount(0);
	expect(await miraPage.content()).not.toContain('15550103');
	await miraPage.context().close();
});

test('a call open to mutual friends can be closed again while nobody has joined, and not after', async ({
	page,
	context
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira');
	const slot = seedCall(ana, bob, { openedAt: Date.now() });
	await signIn(context, ana);
	// Stopped, so the page cannot learn of Mira joining by refreshing before Ana taps.
	await openWithClockStopped(page, `/slots/${slot.id}`);

	await page.getByRole('button', { name: CLOSE }).click();

	// As it was before it was opened, with no trace of having been.
	await expect(page.getByText(OPEN_IT, { exact: true })).toBeVisible();
	await expect(openedLine(page)).toHaveCount(0);
	await expect(page).toHaveURL(`/slots/${slot.id}`);
	expect(stored(slot).openedAt).toBeNull();
	// Said to a screen reader only: on screen the line is simply gone.
	await expect(status(page, 'Closed to mutual friends')).toHaveCount(1);
	await expect(page.getByText('Closed to mutual friends')).not.toBeInViewport();

	await page.getByText(OPEN_IT, { exact: true }).click();
	await page.getByRole('button', { name: 'Yes, open it' }).click();
	await expect(page.getByRole('button', { name: CLOSE })).toBeVisible();
	await expect(status(page, OPENED)).toHaveCount(1);

	// Mira joins while Ana's page still offers to close.
	expect(joinSlot(seedDb(), slot.id, mira.id, Date.now()).ok).toBe(true);
	await page.getByRole('button', { name: CLOSE }).click();

	await expect(status(page, 'Someone has already joined')).toBeVisible();
	await expect(page).toHaveURL(`/slots/${slot.id}?kept=1`);
	await expect(page.getByRole('listitem').filter({ hasText: 'Mira' })).toBeVisible();
	await expect(openedLine(page)).toBeVisible();
	await expect(page.getByRole('button', { name: CLOSE })).toHaveCount(0);
	expect(stored(slot).openedAt).not.toBeNull();
	expect(joined(slot)).toEqual(['Mira']);
});

test('an owner whose page still names one friend does not open the call to another friend’s circle', async ({
	page,
	context,
	baseURL
}) => {
	const { ana, bob } = anaAndBob();
	const mira = seedUser({ displayName: 'Mira' });
	befriend(ana, mira);
	const slot = seedSlot(ana, { startsAt: tomorrowAt(18), claimedBy: bob.id });
	await signIn(context, ana);
	// Stopped, so the page cannot learn of the change by refreshing: the tab stays stale.
	await openWithClockStopped(page, `/slots/${slot.id}`);
	await page.getByText(OPEN_IT, { exact: true }).click();
	await expect(page.getByText('Friends you and Bob both have will see this')).toBeVisible();

	// Bob gives it back and Mira takes it, while Ana's confirm still names Bob.
	expect(releaseSlot(seedDb(), slot.id, bob.id, Date.now()).ok).toBe(true);
	expect(claimSlot(seedDb(), slot.id, mira.id, Date.now()).ok).toBe(true);
	await page.getByRole('button', { name: 'Yes, open it' }).click();

	// Not opened: the warning was about the friends Ana shares with Bob.
	await expect(title(page)).toHaveText(`Mira will call you ${betweenAndDay(slot)}`);
	await expect(status(page, "Mira has it now, so it wasn't opened.")).toBeVisible();
	await expect(page).toHaveURL(`/slots/${slot.id}?changed=1`);
	await expect(openedLine(page)).toHaveCount(0);
	// The confirm that named Bob is closed: the one that names Mira is to be opened and read.
	await expect(page.getByRole('button', { name: 'Yes, open it' })).toBeHidden();
	expect(stored(slot)).toMatchObject({ claimedBy: mira.id, openedAt: null });

	// A post that names nobody, or the wrong person, opens nothing either.
	const wrong: Record<string, string>[] = [{}, { expected: 'Bob' }];
	for (const form of wrong) {
		expect(await postAction(page.request, `/slots/${slot.id}?/open`, baseURL!, form)).toBe(
			`/slots/${slot.id}?changed=1`
		);
	}
	expect(stored(slot).openedAt).toBeNull();

	// From here the warning names Mira, and confirming it opens the call.
	await page.getByText(OPEN_IT, { exact: true }).click();
	await expect(
		page.getByText('Friends you and Mira both have will see this and can join. Mira is told.')
	).toBeVisible();
	await page.getByRole('button', { name: 'Yes, open it' }).click();

	await expect(openedLine(page)).toBeVisible();
	await expect(page).toHaveURL(`/slots/${slot.id}`);
	// The line about who has it is not said twice.
	await expect(status(page, 'has it now')).toHaveCount(0);
	expect(stored(slot)).toMatchObject({ claimedBy: mira.id });
	expect(stored(slot).openedAt).not.toBeNull();
});

test('the last seat goes to whoever taps first, and the other is told it filled up', async ({
	page,
	context,
	browser
}) => {
	const { ana, bob } = anaAndBob();
	// Long names, to look for in what Niko's browser is sent: three letters turn up by chance.
	const names = ['Teodora-already-in-one', 'Teodora-already-in-two', 'Teodora-already-in-three'];
	const seated = names.map((name) => mutualFriend(ana, bob, name));
	const mira = mutualFriend(ana, bob, 'Mira');
	const niko = mutualFriend(ana, bob, 'Niko');
	// Five of six on the call: one seat left.
	const slot = seedCall(ana, bob, { joiners: seated.map((friend) => friend.id) });
	await signIn(context, niko);
	// Stopped, so Niko's page cannot learn of Mira joining by refreshing before Niko taps.
	await openWithClockStopped(page, `/slots/${slot.id}`);
	const miraPage = await openAs(browser, mira, `/slots/${slot.id}`);

	// Both have the button in front of them. Niko knows none of the three who are in: he is told
	// how many they are, and no name.
	await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
	await expect(page.getByText('With 3 others', { exact: true })).toBeVisible();
	const data = await (await page.request.get(`/slots/${slot.id}/__data.json`)).text();
	expect(data).toContain('moreCount');
	for (const name of names) {
		expect(await page.content(), name).not.toContain(name);
		expect(data, name).not.toContain(name);
	}
	await miraPage.getByRole('button', { name: 'Join', exact: true }).click();
	await expect(title(miraPage)).toContainText("You're in");
	await miraPage.context().close();

	await page.getByRole('button', { name: 'Join', exact: true }).click();

	await expect(title(page)).toHaveText(FULL);
	await expect(page).toHaveURL(`/slots/${slot.id}?full=1`);
	await expect(page.getByText(`Ana · ${rangeAndDay(slot)}`)).toBeVisible();
	await expect(page.getByRole('link', { name: FEED_LINK })).toHaveAttribute('href', '/');
	await expect(page.getByRole('button', { name: 'Join', exact: true })).toHaveCount(0);
	expect(joined(slot)).toEqual([...names, 'Mira']);

	// Opened again later, it is simply taken, in the feed as well: no Join anywhere.
	await page.goto(`/slots/${slot.id}`);
	await expect(title(page)).toHaveText('Taken');
	await page.goto('/');
	await expect(page.getByRole('article').getByText('Taken', { exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Join', exact: true })).toHaveCount(0);
});

test('a friend who joined leaves after a confirm, and may join again', async ({
	page,
	context,
	baseURL
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira');
	const slot = seedCall(ana, bob, { joiners: [mira.id] });
	await signIn(context, mira);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);
	await expect(title(page)).toHaveText(`You're in — Ana will call you ${betweenAndDay(slot)}`);

	await expect(page.getByRole('button', { name: 'Yes, leave' })).toBeHidden();
	await page.getByText("Can't make it", { exact: true }).click();
	await expect(page.getByText('Leave this call?')).toBeVisible();
	// Nothing happens until the confirm.
	expect(joined(slot)).toEqual(['Mira']);

	await page.getByRole('button', { name: 'Yes, leave' }).click();

	await expect(status(page, "You're out.")).toBeVisible();
	await expect(page).toHaveURL(`/slots/${slot.id}?left=1`);
	// Her seat is free again, for her as for anyone.
	await expect(title(page)).toHaveText(`Ana and Bob are catching up ${rangeAndDay(slot)}`);
	await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'WhatsApp Ana' })).toHaveCount(0);
	expect(joined(slot)).toEqual([]);
	expect(stored(slot).openedAt).not.toBeNull();

	// Loaded afresh, the page no longer carries how to reach Ana at all.
	await page.reload();
	expect(await page.content()).not.toContain('15550100');

	// A second leave (the double tap) finds no seat to give up: the page, no error.
	expect(await postAction(page.request, `/slots/${slot.id}?/leave`, baseURL!)).toBe(
		`/slots/${slot.id}`
	);

	await page.getByRole('button', { name: 'Join', exact: true }).click();
	await expect(title(page)).toContainText("You're in");
	// Joining twice is joining once.
	expect(await postAction(page.request, `/slots/${slot.id}?/join`, baseURL!)).toBe(
		`/slots/${slot.id}`
	);
	expect(joined(slot)).toEqual(['Mira']);
});

test('a Join from a page gone stale, and a seat lost to unfriending, land on the ordinary page', async ({
	page,
	context,
	browser
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira');
	const teo = mutualFriend(ana, bob, 'Teo');
	const slot = seedCall(ana, bob, { openedAt: Date.now() });
	const joinedByTeo = seedCall(ana, bob, { startsAt: tomorrowAt(20), joiners: [teo.id] });
	await signIn(context, mira);
	// Stopped, so Mira's page cannot learn of the closing by refreshing before she taps.
	await openWithClockStopped(page, `/slots/${slot.id}`);
	await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible();

	// Ana closes it again while Mira still has the button.
	expect(closeToMutuals(seedDb(), slot.id, ana.id, Date.now()).ok).toBe(true);
	await page.getByRole('button', { name: 'Join', exact: true }).click();

	// What any friend of Ana's sees of a call someone holds: no error, and no reason given.
	await expect(title(page)).toHaveText('Taken');
	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(page.getByRole('link', { name: FEED_LINK })).toBeVisible();
	await expect(page.getByRole('status').filter({ hasText: /\S/ })).toHaveCount(0);
	expect(joined(slot)).toEqual([]);

	// Teo joined the other call, and then he and Ana stopped being friends: his seat is gone,
	// and the call is to him what it is to anyone who is not Ana's friend.
	const teoPage = await openAs(browser, teo, `/slots/${joinedByTeo.id}`);
	await expect(title(teoPage)).toContainText("You're in");
	removeFriendship(seedDb(), ana.id, teo.id, Date.now());
	await teoPage.reload();
	await expect(title(teoPage)).toHaveText("That one's gone");
	expect(await teoPage.content()).not.toContain('15550100');
	expect(joined(joinedByTeo)).toEqual([]);
	await teoPage.context().close();
});

test('the claimer gives a group call back: the others carry on, and the next friend has the call without a word', async ({
	page,
	context,
	browser
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira', '+15550102');
	const teo = mutualFriend(ana, bob, 'Teo');
	const slot = seedCall(ana, bob, { joiners: [mira.id, teo.id] });
	await signIn(context, bob);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);

	await page.getByText("Can't make it", { exact: true }).click();
	await expect(page.getByText('Give it back? The others carry on without you.')).toBeVisible();
	await page.getByRole('button', { name: 'Yes, give it back' }).click();

	// Bob is off it. It is a call between Ana and Mira now, which he may join like any friend.
	await expect(status(page, "You're out.")).toBeVisible();
	await expect(page).toHaveURL(`/slots/${slot.id}?left=1`);
	await expect(title(page)).toHaveText(`Ana and Mira are catching up ${rangeAndDay(slot)}`);
	await expect(page.getByText('With Teo', { exact: true })).toBeVisible();
	// Mira joined first, so the call is hers; nothing records who left.
	expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: mira.id, releasedBy: null });
	expect(joined(slot)).toEqual(['Teo']);

	// Mira reads what she read before: Teo is still in, so Ana still starts the call.
	const miraPage = await openAs(browser, mira, `/slots/${slot.id}`);
	await expect(title(miraPage)).toHaveText(`You're in — Ana will call you ${betweenAndDay(slot)}`);
	expect(await miraPage.getByRole('main').innerText()).not.toMatch(/claim|promot|Bob/i);

	// Ana is not told who left: her page names the people on the call, and Bob is not one.
	const anaPage = await openAs(browser, ana, `/slots/${slot.id}`);
	await expect(title(anaPage)).toHaveText(`You start the call ${betweenAndDay(slot)}`);
	await expect(anaPage.getByText('Call Mira, then add the others.', { exact: true })).toBeVisible();
	expect(await anaPage.getByRole('main').innerText()).not.toMatch(/can't make it|Bob/i);

	// Teo leaves as well: a call between two again, and the friend who holds it is the one to call.
	expect(leaveSlot(seedDb(), slot.id, teo.id, Date.now()).ok).toBe(true);
	await miraPage.reload();
	await expect(title(miraPage)).toHaveText(`It's yours — call Ana ${betweenAndDay(slot)}`);
	await expect(miraPage.getByRole('link', { name: 'WhatsApp Ana', exact: true })).toHaveAttribute(
		'href',
		'https://wa.me/15550100'
	);
	await miraPage.context().close();
	await anaPage.reload();
	await expect(title(anaPage)).toHaveText(`Mira will call you ${betweenAndDay(slot)}`);
	await anaPage.context().close();
});

test('the owner cancels a group call for everyone, after a confirm that says so', async ({
	page,
	context,
	browser
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira');
	const niko = seedUser({ displayName: 'Niko' });
	befriend(ana, niko);
	const slot = seedCall(ana, bob, { joiners: [mira.id] });
	await signIn(context, ana);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);

	await page.getByText('Cancel', { exact: true }).click();
	await expect(page.getByText('Cancel it for everyone on the call?')).toBeVisible();
	expect(stored(slot).status).toBe('claimed');
	await page.getByRole('button', { name: 'Yes, cancel it' }).click();

	await expect(title(page)).toHaveText('Cancelled');
	expect(stored(slot).status).toBe('cancelled');

	// The friend who had it and the friend who joined are both told; nobody else sees it at all.
	for (const [friend, heading] of [
		[bob, 'Ana had to cancel this one'],
		[mira, 'Ana had to cancel this one'],
		[niko, "That one's gone"]
	] as const) {
		const theirs = await openAs(browser, friend, `/slots/${slot.id}`);
		await expect(title(theirs), friend.displayName).toHaveText(heading);
		// The call is off, and so is the way to reach Ana.
		expect(await theirs.content()).not.toContain('15550100');
		await theirs.context().close();
	}
});

test('the owner sees a friend join within 15 seconds, and hears who starts the call now', async ({
	page,
	context
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira');
	const slot = seedCall(ana, bob, { openedAt: Date.now() });
	await signIn(context, ana);
	await openWithClockStopped(page, `/slots/${slot.id}`);
	await expect(title(page)).toHaveText(`Bob will call you ${betweenAndDay(slot)}`);
	let loads = 0;
	page.on('load', () => loads++);

	expect(joinSlot(seedDb(), slot.id, mira.id, Date.now()).ok).toBe(true);
	await page.clock.fastForward(15_000);

	await expect(title(page)).toHaveText(`You start the call ${betweenAndDay(slot)}`);
	await expect(page.getByRole('listitem').filter({ hasText: 'Mira' })).toBeVisible();
	// Her view of the slot is the same one, so only the heading changed: the status region says
	// it for a screen reader, which hears nothing of a heading that changes by itself.
	await expect(status(page, `You start the call ${betweenAndDay(slot)}`)).toHaveCount(1);
	expect(loads).toBe(0);
});

test('the feed says where a group call stands, and Join opens the page that says who will call', async ({
	page,
	context
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira');
	const others = ['Teo', 'Teo the second', 'Teo the third', 'Teo the fourth'].map((name) =>
		mutualFriend(ana, bob, name)
	);
	const ids = others.map((friend) => friend.id);
	const toJoin = seedCall(ana, bob, {
		note: 'to join',
		startsAt: tomorrowAt(8),
		openedAt: Date.now()
	});
	seedCall(ana, bob, { note: 'in already', startsAt: tomorrowAt(10), joiners: [mira.id] });
	seedCall(ana, bob, { note: 'full up', startsAt: tomorrowAt(12), joiners: ids });
	seedSlot(mira, {
		note: 'mine, grown',
		startsAt: tomorrowAt(14),
		claimedBy: bob.id,
		joiners: [ana.id]
	});
	seedSlot(bob, {
		note: 'held, grown',
		startsAt: tomorrowAt(16),
		claimedBy: mira.id,
		joiners: [ana.id]
	});
	// Open to join with nobody in yet: the card of each of its two people says what it always said.
	seedSlot(mira, {
		note: 'mine, opened',
		startsAt: tomorrowAt(18),
		claimedBy: bob.id,
		openedAt: Date.now()
	});
	seedSlot(bob, {
		note: 'held, opened',
		startsAt: tomorrowAt(20),
		claimedBy: mira.id,
		openedAt: Date.now()
	});
	await signIn(context, mira);
	await page.goto('/');
	const card = (note: string) => page.getByRole('article').filter({ hasText: note });

	await expect(page.getByRole('article')).toHaveCount(7);
	await expect(card('to join').getByText('Catching up with Bob', { exact: true })).toBeVisible();
	await expect(card('in already').getByText("You're in", { exact: true })).toBeVisible();
	await expect(card('full up').getByText('Taken', { exact: true })).toBeVisible();
	await expect(card('mine, grown').getByText('You start the call', { exact: true })).toBeVisible();
	await expect(card('held, grown').getByText("You're in", { exact: true })).toBeVisible();
	await expect(card('mine, opened').getByText('Bob will call you', { exact: true })).toBeVisible();
	await expect(card('held, opened').getByText("You're calling Bob", { exact: true })).toBeVisible();
	// Who joined a call she is not on is for its page, and a full one says nothing of anyone.
	await expect(card('full up')).toContainClass('muted');
	await expect(card('full up').getByText('Teo')).toHaveCount(0);

	// One call can be joined, so there is one Join, and no form posts it: it is a link to the
	// slot's page, a thumb tall, named for the card it is on.
	const join = page.getByRole('link', { name: 'Join', exact: true });
	await expect(join).toHaveCount(1);
	await expect(page.getByRole('button')).toHaveCount(0);
	await expect(join).toHaveAccessibleDescription(/Ana/);
	expect((await join.boundingBox())!.height).toBeGreaterThanOrEqual(44);

	await card('to join').getByRole('link', { name: 'Join', exact: true }).click();

	await expect(page).toHaveURL(`/slots/${toJoin.id}`);
	await expect(title(page)).toHaveText(`Ana and Bob are catching up ${rangeAndDay(toJoin)}`);
	await expect(page.getByText(NUMBERS, { exact: true })).toBeVisible();
	// Tapping it on the card joined nothing.
	expect(joined(toJoin)).toEqual([]);
});

test('a Join tapped while offline says so and can be tapped again', async ({ page, context }) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira');
	const slot = seedCall(ana, bob, { openedAt: Date.now() });
	await signIn(context, mira);
	await page.goto(`/slots/${slot.id}`);
	await hydrated(page);
	const join = page.getByRole('button', { name: 'Join', exact: true });

	await context.setOffline(true);
	await join.click();

	await expect(
		status(page, "You're offline, so you haven't joined yet. Tap again in a moment.")
	).toBeVisible();
	await expect(join).toBeEnabled();
	expect(joined(slot)).toEqual([]);

	await context.setOffline(false);
	await join.click();

	await expect(title(page)).toContainText("You're in");
	expect(joined(slot)).toEqual(['Mira']);
});

test('a signed-out visitor can open, close, join and leave nothing', async ({
	request,
	baseURL
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira');
	const closed = seedCall(ana, bob);
	const opened = seedCall(ana, bob, { startsAt: tomorrowAt(20), joiners: [mira.id] });

	for (const [slot, action] of [
		[closed, 'open'],
		[opened, 'close'],
		[opened, 'join'],
		[opened, 'leave']
	] as const) {
		expect(await postAction(request, `/slots/${slot.id}?/${action}`, baseURL!), action).toBe(
			'/welcome'
		);
	}
	expect(stored(closed).openedAt).toBeNull();
	expect(stored(opened).openedAt).not.toBeNull();
	expect(joined(opened)).toEqual(['Mira']);
});

test.describe('on a 375 px phone', () => {
	test.use({ viewport: { width: 375, height: 740 } });

	test('names of the greatest length, with no spaces, stay inside every group page', async ({
		page,
		context,
		browser
	}) => {
		// 40 characters is the longest name.
		const long = (name: string) => `${name}${name.at(-1)!.repeat(40 - name.length)}`;
		const ana = seedUser({ displayName: long('Ana'), phone: '+15550100' });
		const bob = seedUser({ displayName: long('Bob'), phone: '+15550101' });
		befriend(ana, bob);
		const mira = mutualFriend(ana, bob, long('Mira'), '+15550102');
		const teo = mutualFriend(ana, bob, long('Teo'), '+15550103');
		const niko = mutualFriend(ana, bob, long('Niko'));
		befriend(mira, teo);
		befriend(niko, teo);
		const slot = seedCall(ana, bob, { note: 'n'.repeat(80), joiners: [mira.id, teo.id] });
		const closed = seedCall(ana, bob, { startsAt: tomorrowAt(20) });

		// A friend who may join: both long names in the heading, and the joiners he knows.
		await signIn(context, niko);
		await page.goto(`/slots/${slot.id}`);
		await expect(title(page)).toContainText('are catching up');
		await expect(page.getByText(/^With /)).toBeVisible();
		expect(await overflowing(page)).toEqual([]);
		const join = page.getByRole('button', { name: 'Join', exact: true });
		expect((await join.boundingBox())!.height).toBeGreaterThanOrEqual(44);

		// A friend who joined: everyone on the call, with buttons beside or under each long name.
		const miraPage = await openAs(browser, mira, `/slots/${slot.id}`);
		await expect(title(miraPage)).toContainText("You're in");
		await miraPage.getByText("Can't make it", { exact: true }).click();
		await expect(miraPage.getByText('Leave this call?')).toBeVisible();
		expect(await overflowing(miraPage)).toEqual([]);
		for (const link of await miraPage.getByRole('listitem').getByRole('link').all()) {
			const box = (await link.boundingBox())!;
			expect(box.height).toBeGreaterThanOrEqual(44);
			expect(box.width).toBeGreaterThanOrEqual(44);
		}
		await miraPage.context().close();

		// The owner, starting the call, with the cancel confirm open.
		const anaPage = await openAs(browser, ana, `/slots/${slot.id}`);
		await expect(title(anaPage)).toContainText('You start the call');
		await anaPage.getByText('Cancel', { exact: true }).click();
		await expect(anaPage.getByText('Cancel it for everyone on the call?')).toBeVisible();
		expect(await overflowing(anaPage)).toEqual([]);

		// And her call that is not opened yet, with the confirm that names the friend who has it.
		await anaPage.goto(`/slots/${closed.id}`);
		await anaPage.getByText(OPEN_IT, { exact: true }).click();
		await expect(anaPage.getByText('both have will see this')).toBeVisible();
		expect(await overflowing(anaPage)).toEqual([]);
		await anaPage.getByRole('button', { name: 'Yes, open it' }).click();
		await expect(anaPage.getByRole('button', { name: CLOSE })).toBeVisible();
		expect(await overflowing(anaPage)).toEqual([]);
		expect(
			(await anaPage.getByRole('button', { name: CLOSE }).boundingBox())!.height
		).toBeGreaterThanOrEqual(44);
		await anaPage.context().close();
	});
});

test.describe('on a call with five others listed, on a phone', () => {
	/**
	 * Whether a tap on the button would reach it: at its middle and at the middle of each of its
	 * four edges (its corners are rounded away), the button is what is there, and not the bar at
	 * the bottom of the screen or the button floating over it. Asked of the page as it stands:
	 * nothing here scrolls the button into view.
	 */
	function reachable(page: Page, name: string): Promise<boolean> {
		return page.getByRole('button', { name, exact: true }).evaluate((button) => {
			const box = button.getBoundingClientRect();
			const across = box.left + box.width / 2;
			const down = box.top + box.height / 2;
			return [
				[across, down],
				[across, box.top + 2],
				[across, box.bottom - 2],
				[box.left + 2, down],
				[box.right - 2, down]
			].every(([x, y]) => button.contains(document.elementFromPoint(x, y)));
		});
	}

	for (const [width, height] of [
		[375, 740],
		[320, 568]
	]) {
		test(`a confirm that opens at the end of the page comes clear of the bottom bar (${width} px)`, async ({
			browser
		}) => {
			const { ana, bob } = anaAndBob();
			const mira = mutualFriend(ana, bob, 'Mira', '+15550102');
			const others = ['Teo', 'Teo the second', 'Teo the third'].map((name, at) =>
				mutualFriend(ana, bob, name, `+1555011${at}`)
			);
			for (const friend of others) befriend(mira, friend);
			const slot = seedCall(ana, bob, {
				note: 'walking the dog',
				joiners: [mira.id, ...others.map((friend) => friend.id)]
			});
			const closed = seedCall(ana, bob, { note: 'walking the dog', startsAt: tomorrowAt(20) });
			const open = async (user: User, path: string) => {
				const context = await browser.newContext({
					timezoneId: 'UTC',
					viewport: { width, height }
				});
				await signIn(context, user);
				const page = await context.newPage();
				await page.goto(path);
				await hydrated(page);
				return page;
			};

			// A friend who joined: five others listed, and "Can't make it" at the very end.
			const miraPage = await open(mira, `/slots/${slot.id}`);
			await expect(miraPage.getByRole('listitem').filter({ hasText: 'Teo' })).toHaveCount(3);
			await miraPage.getByText("Can't make it", { exact: true }).click();
			for (const name of ['Yes, leave', 'Stay']) {
				await expect.poll(() => reachable(miraPage, name), name).toBe(true);
			}
			await miraPage.context().close();

			// The owner: "Cancel" under the whole list.
			const anaPage = await open(ana, `/slots/${slot.id}`);
			await anaPage.getByText('Cancel', { exact: true }).click();
			for (const name of ['Yes, cancel it', 'Keep it']) {
				await expect.poll(() => reachable(anaPage, name), name).toBe(true);
			}

			// And the confirm inside the card of a call that is not opened yet.
			await anaPage.goto(`/slots/${closed.id}`);
			await anaPage.getByText(OPEN_IT, { exact: true }).click();
			for (const name of ['Yes, open it', 'Not now']) {
				await expect.poll(() => reachable(anaPage, name), name).toBe(true);
			}
			await anaPage.context().close();
		});
	}

	test('the confirm glides into view, and jumps there for someone who asked for less motion', async ({
		browser
	}) => {
		const { ana, bob } = anaAndBob();
		const mira = mutualFriend(ana, bob, 'Mira');
		const others = ['Teo', 'Teo the second', 'Teo the third'].map((name) =>
			mutualFriend(ana, bob, name)
		);
		const slot = seedCall(ana, bob, { joiners: [mira.id, ...others.map((friend) => friend.id)] });

		for (const [reducedMotion, behaviour] of [
			['no-preference', 'smooth'],
			['reduce', 'instant']
		] as const) {
			const context = await browser.newContext({
				timezoneId: 'UTC',
				viewport: { width: 375, height: 500 },
				reducedMotion
			});
			await signIn(context, mira);
			// Notes how each scroll into view was asked for.
			await context.addInitScript(() => {
				const asked: unknown[] = [];
				Object.assign(window, { scrollsAskedFor: asked });
				type Scroll = (this: Element, options?: boolean | ScrollIntoViewOptions) => void;
				const scroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')!
					.value as Scroll;
				Element.prototype.scrollIntoView = function (options) {
					asked.push(typeof options === 'object' ? options.behavior : options);
					scroll.call(this, options);
				};
			});
			const page = await context.newPage();
			await page.goto(`/slots/${slot.id}`);
			await hydrated(page);

			// Opened from the keyboard: a click would first scroll the opener into view itself.
			await page.locator('summary').filter({ hasText: "Can't make it" }).focus();
			await page.keyboard.press('Enter');

			await expect.poll(() => reachable(page, 'Yes, leave'), reducedMotion).toBe(true);
			await expect.poll(() => reachable(page, 'Stay'), reducedMotion).toBe(true);
			expect(
				await page.evaluate(
					() => (window as unknown as { scrollsAskedFor: unknown[] }).scrollsAskedFor
				),
				reducedMotion
			).toEqual([behaviour]);

			// Closing it again scrolls nothing.
			await page.getByRole('button', { name: 'Stay' }).click();
			await expect(page.getByRole('button', { name: 'Yes, leave' })).toBeHidden();
			expect(
				await page.evaluate(
					() => (window as unknown as { scrollsAskedFor: unknown[] }).scrollsAskedFor
				)
			).toHaveLength(1);
			await context.close();
		}
	});
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('the owner opens a call with a friend whose name has a line break in it', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		// No screen lets a name like this through (#42 cleans it when it is saved); one stored some
		// other way must still match. A browser posts the form's line break as CR LF, not as it
		// stands in the page.
		const bob = seedUser({ displayName: 'Bob' });
		bob.displayName = 'Bob\nwith a second line';
		seedDb().update(users).set({ displayName: bob.displayName }).where(eq(users.id, bob.id)).run();
		befriend(ana, bob);
		const slot = seedSlot(ana, { startsAt: tomorrowAt(18), claimedBy: bob.id });
		const bobsRow = seedDb().select().from(users).where(eq(users.id, bob.id)).get();
		expect(bobsRow?.displayName).toContain('\n');
		await signIn(context, ana);
		await page.goto(`/slots/${slot.id}`);

		await page.getByText(OPEN_IT, { exact: true }).click();
		await page.getByRole('button', { name: 'Yes, open it' }).click();

		await expect(openedLine(page)).toBeVisible();
		await expect(page).toHaveURL(`/slots/${slot.id}`);
		expect(stored(slot).openedAt).not.toBeNull();
	});

	test('opening, closing, joining and leaving all work as plain form posts', async ({
		page,
		context,
		browser
	}) => {
		const { ana, bob } = anaAndBob();
		const mira = mutualFriend(ana, bob, 'Mira');
		const slot = seedCall(ana, bob);
		// Bob, the friend who has the call, may open it as Ana may.
		await signIn(context, bob);
		await page.goto(`/slots/${slot.id}`);

		await page.getByText(OPEN_IT, { exact: true }).click();
		await expect(
			page.getByText('Friends you and Ana both have will see this and can join. Ana is told.')
		).toBeVisible();
		await page.getByRole('button', { name: 'Yes, open it' }).click();

		await expect(openedLine(page)).toBeVisible();
		// A redirect after the post: reloading this address cannot post it again.
		await expect(page).toHaveURL(`/slots/${slot.id}`);
		expect(stored(slot).openedAt).not.toBeNull();

		await page.getByRole('button', { name: CLOSE }).click();

		await expect(page.getByText(OPEN_IT, { exact: true })).toBeVisible();
		await expect(page).toHaveURL(`/slots/${slot.id}`);
		expect(stored(slot).openedAt).toBeNull();

		await page.getByText(OPEN_IT, { exact: true }).click();
		await page.getByRole('button', { name: 'Yes, open it' }).click();
		await expect(openedLine(page)).toBeVisible();

		const miraPage = await openAs(browser, mira, `/slots/${slot.id}`, { scripts: false });
		await miraPage.getByRole('button', { name: 'Join', exact: true }).click();

		await expect(title(miraPage)).toHaveText(
			`You're in — Ana will call you ${betweenAndDay(slot)}`
		);
		await expect(miraPage).toHaveURL(`/slots/${slot.id}`);
		expect(joined(slot)).toEqual(['Mira']);

		await miraPage.getByText("Can't make it", { exact: true }).click();
		await miraPage.getByRole('button', { name: 'Yes, leave' }).click();

		await expect(status(miraPage, "You're out.")).toBeVisible();
		await expect(miraPage).toHaveURL(`/slots/${slot.id}?left=1`);
		await expect(miraPage.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
		expect(joined(slot)).toEqual([]);
		await miraPage.context().close();
	});
});
