import { expect, test, type Locator, type Page } from '@playwright/test';
import { listMessages } from '#lib/server/chat/index.ts';
import { insertSlot } from '#lib/server/db/fixtures.ts';
import { eq } from 'drizzle-orm';
import { users, type Slot, type User } from '#lib/server/db/schema.ts';
import { claimSlot, joinSlot, releaseSlot } from '#lib/server/slots/index.ts';
import { formatTime } from '#lib/time.ts';
import { hydrated } from '../../../../e2e/hydration.ts';
import { befriend, seedDb, seedMessage, seedSlot, seedUser, signIn } from '../../../../e2e/seed.ts';
import {
	betweenAndDay,
	openAs,
	openWithClockStopped,
	overflowing,
	postAction,
	stored,
	title,
	tomorrowAt
} from './slot-test-helpers.ts';

// The chat of a call: a few words between the people on it, under the call's card.
//
// No person here ever has a push subscription (see `e2e/push.ts`): the server under test sends
// for real, and every message written here is announced to the people on its call. With no
// subscription anywhere, that reaches nobody.
//
// Nothing here tests a limit (20 messages a minute, 200 a chat, one notification a minute): the
// counts are in the server's memory and shared by every test.

// The times on the page are in the browser's zone: pin it, so the expected text can be worked out.
test.use({ timezoneId: 'UTC' });

const MINUTE_MS = 60 * 1000;

/**
 * Texts for the tests that look for a message's absence in a page's source. That source also
 * holds random ids and hashed file names, in which a short word turns up by chance.
 */
const BEFORE_SHE_JOINED = 'Written-before-anybody-else-came-on-this-call';
const AFTER_SHE_JOINED = 'Written-once-the-third-friend-was-on-the-call';

/** Ana, who posts the slots here, and Bob, her friend who claims them. */
function anaAndBob(): { ana: User; bob: User } {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob', phone: '+15550101' });
	befriend(ana, bob);
	return { ana, bob };
}

/** A friend of both Ana and Bob: someone who may join a call of theirs. */
function mutualFriend(ana: User, bob: User, displayName: string): User {
	const friend = seedUser({ displayName, phone: '+15550102' });
	befriend(ana, friend);
	befriend(bob, friend);
	return friend;
}

/**
 * Ana's slot tomorrow from 18:00 to 19:00, which Bob claimed a minute ago (and `joiners` joined
 * then too). A minute ago, so that a test can seed messages and joins after the claim that are
 * still in the past: what someone then writes on the page comes after all of them.
 */
function seedCall(ana: User, bob: User, input: Parameters<typeof insertSlot>[2] = {}): Slot {
	return insertSlot(
		seedDb(),
		ana.id,
		{ startsAt: tomorrowAt(18), claimedBy: bob.id, ...input },
		Date.now() - MINUTE_MS
	);
}

/**
 * When Bob's claim was stamped. Who reads a message is decided by comparing times, so the tests
 * that care give every message and every join a time of its own, counted from this one.
 */
function claimedAt(slot: Slot): number {
	return stored(slot).claimedAt!;
}

/** What the chat holds, as its owner reads it: every message, oldest first. */
function written(slot: Slot, owner: User): string[] {
	const chat = listMessages(seedDb(), slot.id, owner.id, Date.now());
	return (chat?.items ?? []).flatMap((item) => (item.kind === 'message' ? [item.body] : []));
}

function log(page: Page) {
	return page.getByRole('log', { name: 'Chat' });
}

/** The lines of the chat on screen: messages and "joined" lines, in order. */
function lines(page: Page) {
	return log(page).getByRole('listitem');
}

function field(page: Page) {
	return page.getByLabel('Message', { exact: true });
}

function send(page: Page) {
	return page.getByRole('button', { name: 'Send', exact: true });
}

/** The line under the field that says why a message was not sent. Always in the page. */
function refusal(page: Page) {
	return page.locator('form[action="?/say"] + [role="status"]');
}

test('two people on a call write to each other, and each sees the other’s line without reloading', async ({
	page,
	context,
	browser
}) => {
	const { ana, bob } = anaAndBob();
	const slot = seedCall(ana, bob);
	await signIn(context, ana);
	await openWithClockStopped(page, `/slots/${slot.id}`);
	// Bob's clock is stopped too: his page brings Ana's answer when the test says so.
	const bobsContext = await browser.newContext({ timezoneId: 'UTC' });
	await signIn(bobsContext, bob);
	const bobs = await bobsContext.newPage();
	await openWithClockStopped(bobs, `/slots/${slot.id}`);
	const steps = (on: Page) => on.evaluate(() => history.length);
	const bobsSteps = await steps(bobs);
	// An empty chat is a field and a button, and says nothing of being empty.
	await expect(lines(page)).toHaveCount(0);
	await expect(field(page)).toHaveAttribute('placeholder', 'Message');
	expect(await page.getByRole('main').innerText()).not.toMatch(/no messages|nothing|yet|\b0\b/i);
	let loads = 0;
	page.on('load', () => loads++);
	const requests: string[] = [];
	page.on('request', (request) => requests.push(new URL(request.url()).pathname));

	// Bob writes, with a tap on Send.
	await field(bobs).fill('Calling in 5');
	await send(bobs).click();

	// His own line, marked as his for a screen reader; the field is empty and still has the focus.
	await expect(lines(bobs)).toHaveText([/^You\s+Calling in 5\s+\d\d:\d\d$/]);
	await expect(field(bobs)).toHaveValue('');
	await expect(field(bobs)).toBeFocused();
	await expect(bobs).toHaveURL(`/slots/${slot.id}`);
	// Drawn as his own (on the other side), with no name over it.
	await expect(lines(bobs).first()).toHaveClass(/\bmine\b/);
	await expect(lines(bobs).first().locator('.who')).toHaveCount(0);
	// A message is no step in the browser's history: Back leaves the page, not the last line.
	expect(await steps(bobs)).toBe(bobsSteps);
	expect(written(slot, ana)).toEqual(['Calling in 5']);

	// Ana's page asks every 5 seconds while it has a chat, not more often.
	await page.clock.fastForward(4_999);
	expect(requests).toEqual([]);
	await expect(lines(page)).toHaveCount(0);

	await page.clock.fastForward(1);

	// Under his name, with the time it was written (in her zone).
	await expect(lines(page)).toHaveText([/^Bob\s+Calling in 5\s+\d\d:\d\d$/]);
	await expect(lines(page).first()).not.toHaveClass(/\bmine\b/);
	await expect(lines(page).first().locator('.who')).toHaveText('Bob');
	const sentAt = listMessages(seedDb(), slot.id, ana.id, Date.now())!.items[0].at;
	await expect(log(page).locator('time')).toHaveText(formatTime(sentAt, 'UTC'));
	await expect(log(page).locator('time')).toHaveAttribute(
		'datetime',
		new Date(sentAt).toISOString()
	);
	expect(loads).toBe(0);

	// She answers with the Enter key.
	await field(page).fill('ok, on the balcony');
	await field(page).press('Enter');

	await expect(lines(page)).toHaveText([/^Bob\s+Calling in 5/, /^You\s+ok, on the balcony/]);
	await expect(field(page)).toHaveValue('');
	await expect(field(page)).toBeFocused();
	expect(loads).toBe(0);
	// Bob's page brings it by itself, at its next turn.
	await bobs.clock.fastForward(5_000);
	await expect(lines(bobs)).toHaveText([/^You\s+Calling in 5/, /^Ana\s+ok, on the balcony/]);
	await bobsContext.close();
});

test('a friend who joins reads only what was written after, and the others see where she came in', async ({
	page,
	context,
	browser
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira');
	const slot = seedCall(ana, bob, { openedAt: Date.now() - MINUTE_MS });
	const claimed = claimedAt(slot);
	seedMessage(slot, bob, { body: BEFORE_SHE_JOINED, at: claimed + 1000 });
	expect(joinSlot(seedDb(), slot.id, mira.id, claimed + 2000).ok).toBe(true);
	seedMessage(slot, ana, { body: AFTER_SHE_JOINED, at: claimed + 3000 });

	// The owner reads all of it, with a line where Mira joined. That line has no time.
	await signIn(context, ana);
	await page.goto(`/slots/${slot.id}`);
	await expect(lines(page)).toHaveText([
		new RegExp(`^Bob\\s+${BEFORE_SHE_JOINED}\\s+\\d\\d:\\d\\d$`),
		'Mira joined',
		new RegExp(`^You\\s+${AFTER_SHE_JOINED}\\s+\\d\\d:\\d\\d$`)
	]);

	// Mira reads from her line on. What came before is neither on her page nor in its data.
	const miras = await openAs(browser, mira, `/slots/${slot.id}`);
	await hydrated(miras);
	await expect(lines(miras)).toHaveText([new RegExp(`^Ana\\s+${AFTER_SHE_JOINED}`)]);
	expect(await miras.content()).not.toContain(BEFORE_SHE_JOINED);
	const data = await miras.context().request.get(`/slots/${slot.id}/__data.json`);
	const sent = await data.text();
	expect(sent).toContain(AFTER_SHE_JOINED);
	expect(sent).not.toContain(BEFORE_SHE_JOINED);

	// She writes, and all three have it.
	await field(miras).fill('Add me when you start');
	await send(miras).click();
	await expect(lines(miras)).toHaveCount(2);
	await page.reload();
	await expect(lines(page)).toHaveCount(4);
	await expect(lines(page).last()).toHaveText(/^Mira\s+Add me when you start/);
	await miras.context().close();
});

test('a friend who may join a call sees no trace of its chat, and cannot write in it', async ({
	browser,
	baseURL
}) => {
	const { ana, bob } = anaAndBob();
	const mira = mutualFriend(ana, bob, 'Mira');
	const slot = seedCall(ana, bob, { openedAt: Date.now() });
	seedMessage(slot, bob, { body: BEFORE_SHE_JOINED, at: claimedAt(slot) + 1000 });

	const miras = await openAs(browser, mira, `/slots/${slot.id}`);
	await expect(title(miras)).toContainText('are catching up');
	await expect(log(miras)).toHaveCount(0);
	await expect(field(miras)).toHaveCount(0);
	const html = await miras.content();
	const data = await (await miras.context().request.get(`/slots/${slot.id}/__data.json`)).text();
	for (const absent of [BEFORE_SHE_JOINED, 'authorName', 'joinedName']) {
		expect(html, absent).not.toContain(absent);
		expect(data, absent).not.toContain(absent);
	}
	expect(data).not.toContain('"chat"');

	// Posting to the chat anyway is answered like any other action from off the call.
	for (const body of [AFTER_SHE_JOINED, '', 'a'.repeat(3000)]) {
		expect(
			await postAction(miras.context().request, `/slots/${slot.id}?/say`, baseURL!, { body })
		).toBe(`/slots/${slot.id}`);
	}
	expect(written(slot, ana)).toEqual([BEFORE_SHE_JOINED]);
	await miras.context().close();
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test('a message is sent by the form and the page comes back clean', async ({ browser }) => {
		const { ana, bob } = anaAndBob();
		const slot = seedCall(ana, bob);
		const bobs = await openAs(browser, bob, `/slots/${slot.id}`, { scripts: false });

		await field(bobs).fill('Calling in 5');
		await send(bobs).click();

		await expect(bobs).toHaveURL(`/slots/${slot.id}`);
		await expect(lines(bobs)).toHaveText([/^You\s+Calling in 5/]);
		await expect(field(bobs)).toHaveValue('');
		await expect(refusal(bobs)).toHaveText('');
		await bobs.context().close();
	});

	test('a refused message comes back in the field with the reason under it', async ({
		browser
	}) => {
		const { ana, bob } = anaAndBob();
		const slot = seedCall(ana, bob);
		const bobs = await openAs(browser, bob, `/slots/${slot.id}`, { scripts: false });
		// No rule is on the page until one is broken.
		await expect(refusal(bobs)).toHaveText('');
		expect(await bobs.getByRole('main').innerText()).not.toMatch(/500|characters/);

		await field(bobs).fill('   ');
		await send(bobs).click();
		await expect(refusal(bobs)).toHaveText('Type a message');
		await expect(field(bobs)).toHaveValue('   ');

		// One character too many: all of it comes back, to be shortened.
		const tooLong = `${'a'.repeat(500)}b`;
		await field(bobs).fill(tooLong);
		await send(bobs).click();
		await expect(refusal(bobs)).toHaveText('Keep it to 500 characters or fewer');
		await expect(field(bobs)).toHaveValue(tooLong);

		// Far too many: the first 2000 come back.
		await field(bobs).fill('ab'.repeat(1500));
		await send(bobs).click();
		await expect(refusal(bobs)).toHaveText('Keep it to 500 characters or fewer');
		await expect(field(bobs)).toHaveValue('ab'.repeat(1000));
		expect(written(slot, ana)).toEqual([]);

		// Mended, it is sent, and the reason is gone.
		await field(bobs).fill('a'.repeat(500));
		await send(bobs).click();
		await expect(bobs).toHaveURL(`/slots/${slot.id}`);
		await expect(refusal(bobs)).toHaveText('');
		await expect(lines(bobs)).toHaveCount(1);
		expect(written(slot, ana)).toEqual(['a'.repeat(500)]);
		await bobs.context().close();
	});
});

test.describe('the field while a message is on its way', () => {
	test('a refused message keeps its text and the focus, and the next good one clears the reason', async ({
		page,
		context
	}) => {
		const { ana, bob } = anaAndBob();
		const slot = seedCall(ana, bob);
		await signIn(context, bob);
		// A flag left in the address by an earlier action must not turn a refusal into a new page.
		await openWithClockStopped(page, `/slots/${slot.id}?kept=1`);
		let loads = 0;
		page.on('load', () => loads++);

		await field(page).fill('   ');
		await send(page).click();

		await expect(refusal(page)).toHaveText('Type a message');
		await expect(field(page)).toHaveValue('   ');
		await expect(field(page)).toBeFocused();
		await expect(send(page)).toBeEnabled();
		await expect(page).toHaveURL(`/slots/${slot.id}?kept=1`);

		await field(page).fill('Calling in 5');
		await field(page).press('Enter');

		await expect(lines(page)).toHaveText([/^You\s+Calling in 5/]);
		await expect(refusal(page)).toHaveText('');
		await expect(field(page)).toHaveValue('');
		await expect(field(page)).toBeFocused();
		expect(loads).toBe(0);
	});

	test('while the server has not answered, the text, the focus and the list stay, and what is typed meanwhile is kept', async ({
		page,
		context
	}) => {
		const { ana, bob } = anaAndBob();
		const slot = seedCall(ana, bob);
		seedMessage(slot, ana, { body: 'Are you there?', at: claimedAt(slot) + 1000 });
		await signIn(context, bob);
		await openWithClockStopped(page, `/slots/${slot.id}`);
		// Each post is held until the test lets it through.
		let letThrough = () => {};
		let held = Promise.resolve();
		const hold = () => {
			held = new Promise<void>((resolve) => (letThrough = resolve));
		};
		let posts = 0;
		await page.route(
			(url) => url.search.startsWith('?/say'),
			async (route) => {
				posts++;
				await held;
				await route.continue();
			}
		);

		// Sent with the Enter key, then Send tapped while it is on its way.
		hold();
		await field(page).fill('Calling in 5');
		await field(page).press('Enter');
		await expect.poll(() => posts).toBe(1);

		// Under way: the text, the list and the focus are as they were; Send looks switched off
		// and says so, but is not: a disabled button would drop the focus.
		await expect(field(page)).toHaveValue('Calling in 5');
		await expect(field(page)).toBeFocused();
		await expect(field(page)).toBeEditable();
		await expect(send(page)).toHaveAttribute('aria-disabled', 'true');
		await expect(send(page)).toHaveJSProperty('disabled', false);
		await expect(lines(page)).toHaveText([/^Ana\s+Are you there\?/]);
		// The tap sends nothing more, and leaves the focus in the field: a phone keeps its keyboard.
		// (`force`: Playwright will not tap what says it is switched off; a finger will.)
		await send(page).click({ force: true });
		await expect(field(page)).toBeFocused();
		// The person types on.
		await page.keyboard.press('End');
		await page.keyboard.type(' or maybe 10');
		await expect(field(page)).toHaveValue('Calling in 5 or maybe 10');

		letThrough();

		// What was sent is on the list; what was typed since is still in the field, with the focus.
		await expect(lines(page)).toHaveText([/^Ana\s+Are you there\?/, /^You\s+Calling in 5\s/]);
		await expect(field(page)).toHaveValue('or maybe 10');
		await expect(field(page)).toBeFocused();
		await expect(send(page)).not.toHaveAttribute('aria-disabled');
		expect(posts).toBe(1);
		expect(written(slot, ana)).toEqual(['Are you there?', 'Calling in 5']);

		// Two taps on Send: one post, and the focus back in the field after each and at the end.
		hold();
		await send(page).click();
		await expect.poll(() => posts).toBe(2);
		await expect(field(page)).toBeFocused();
		await send(page).click({ force: true });
		await expect(field(page)).toBeFocused();
		letThrough();
		await expect(lines(page)).toHaveCount(3);
		await expect(field(page)).toBeFocused();
		expect(posts).toBe(2);
		expect(written(slot, ana)).toEqual(['Are you there?', 'Calling in 5', 'or maybe 10']);
	});

	test('with no signal the page stays, says so under the field, and the same text is sent on the next tap', async ({
		page,
		context
	}) => {
		const { ana, bob } = anaAndBob();
		const slot = seedCall(ana, bob);
		await signIn(context, bob);
		await openWithClockStopped(page, `/slots/${slot.id}`);
		let loads = 0;
		page.on('load', () => loads++);

		await context.setOffline(true);
		await field(page).fill('Calling in 5');
		await send(page).click();

		await expect(refusal(page)).toHaveText(
			"You're offline, so it wasn't sent. Tap again in a moment."
		);
		await expect(field(page)).toHaveValue('Calling in 5');
		await expect(field(page)).toBeFocused();
		await expect(send(page)).toBeEnabled();
		await expect(page).toHaveURL(`/slots/${slot.id}`);
		expect(written(slot, ana)).toEqual([]);

		await context.setOffline(false);
		await send(page).click();

		await expect(lines(page)).toHaveText([/^You\s+Calling in 5/]);
		await expect(refusal(page)).toHaveText('');
		await expect(field(page)).toHaveValue('');
		await expect(field(page)).toBeFocused();
		expect(loads).toBe(0);
	});

	test('the page bringing new messages never touches what is being typed', async ({
		page,
		context
	}) => {
		const { ana, bob } = anaAndBob();
		const slot = seedCall(ana, bob);
		await signIn(context, ana);
		await openWithClockStopped(page, `/slots/${slot.id}`);
		// Half a message, with the caret put back into the middle of it.
		await field(page).fill('half a mess');
		await field(page).evaluate((input: HTMLInputElement) => input.setSelectionRange(4, 4));
		const typing = () =>
			field(page).evaluate((input: HTMLInputElement) => ({
				value: input.value,
				caret: [input.selectionStart, input.selectionEnd],
				focused: document.activeElement === input
			}));
		const untouched = { value: 'half a mess', caret: [4, 4], focused: true };
		expect(await typing()).toEqual(untouched);

		// Two turns of the refresh, each bringing a line.
		seedMessage(slot, bob, { body: 'Calling in 5', at: claimedAt(slot) + 1000 });
		await page.clock.fastForward(5_000);
		await expect(lines(page)).toHaveCount(1);
		expect(await typing()).toEqual(untouched);

		seedMessage(slot, bob, { body: 'Make that 10', at: claimedAt(slot) + 2000 });
		await page.clock.fastForward(5_000);
		await expect(lines(page)).toHaveText([/Calling in 5/, /Make that 10/]);
		expect(await typing()).toEqual(untouched);
	});
});

test('the list starts at the newest line and follows new ones only while the person is at the bottom', async ({
	page,
	context
}) => {
	const { ana, bob } = anaAndBob();
	const slot = seedCall(ana, bob);
	const claimed = claimedAt(slot);
	for (let line = 1; line <= 30; line++) {
		seedMessage(slot, bob, { body: `line ${line} of thirty`, at: claimed + line });
	}
	await signIn(context, ana);
	await openWithClockStopped(page, `/slots/${slot.id}`);
	const line = (text: string) => lines(page).filter({ hasText: text });
	const scrolledTo = () => log(page).evaluate((list) => list.scrollTop);

	// A few lines tall, scrolled to the end.
	await expect(line('line 30 of thirty')).toBeInViewport();
	await expect(line('line 1 of thirty')).not.toBeInViewport();
	const box = await log(page).boundingBox();
	expect(box!.height).toBeLessThanOrEqual(11 * 16 + 1);

	// At the bottom: a new line is shown as it arrives.
	seedMessage(slot, bob, { body: 'the first new line', at: claimed + 1000 });
	await page.clock.fastForward(5_000);
	await expect(line('the first new line')).toBeInViewport();

	// Scrolled up to read: a new line arrives below and the list stays where it was put. The
	// page hears of the scroll when the browser sends the event: wait for that, not for a time.
	await log(page).evaluate(
		(list) =>
			new Promise<void>((done) => {
				list.addEventListener('scroll', () => done(), { once: true });
				list.scrollTop = 0;
			})
	);
	await expect(line('line 1 of thirty')).toBeInViewport();
	seedMessage(slot, bob, { body: 'the second new line', at: claimed + 2000 });
	await page.clock.fastForward(5_000);
	await expect(line('the second new line')).toHaveCount(1);
	expect(await scrolledTo()).toBe(0);
	await expect(line('the second new line')).not.toBeInViewport();

	// Their own message takes them back to the end.
	await field(page).fill('my own line');
	await field(page).press('Enter');
	await expect(line('my own line')).toBeInViewport();

	// The list can be reached and scrolled with the keyboard: it is the stop before the field.
	// Chromium lets the keyboard into any box that scrolls; Safari only with a `tabindex`.
	await expect(log(page)).toHaveAttribute('tabindex', '0');
	await page.keyboard.press('Shift+Tab');
	await expect(log(page)).toBeFocused();
	await page.keyboard.press('Home');
	await expect.poll(scrolledTo).toBe(0);
	await expect(line('line 1 of thirty')).toBeInViewport();
});

test('an owner’s open slot becomes a chat page through the refresh, and asks every 5 seconds only while it is one', async ({
	page,
	context
}) => {
	const { ana, bob } = anaAndBob();
	const slot = seedSlot(ana, { startsAt: tomorrowAt(18) });
	await signIn(context, ana);
	await openWithClockStopped(page, `/slots/${slot.id}`);
	await expect(page.getByText('Open to your friends')).toBeVisible();
	await expect(field(page)).toHaveCount(0);
	let loads = 0;
	page.on('load', () => loads++);
	let asked: string[] = [];
	page.on('request', (request) => asked.push(new URL(request.url()).pathname));
	const health = () => asked.filter((path) => path === '/health').length;

	// Bob claims it. Open, the page asks every 15 seconds.
	expect(claimSlot(seedDb(), slot.id, bob.id, Date.now()).ok).toBe(true);
	await page.clock.fastForward(14_999);
	expect(asked).toEqual([]);
	await page.clock.fastForward(1);
	await expect(title(page)).toHaveText(`Bob will call you ${betweenAndDay(slot)}`);
	await expect(field(page)).toBeVisible();

	// Now it has a chat, and asks every 5.
	asked = [];
	seedMessage(slot, bob, { body: 'Calling in 5', at: claimedAt(slot) + 1000 });
	await page.clock.fastForward(4_999);
	expect(asked).toEqual([]);
	await page.clock.fastForward(1);
	await expect(lines(page)).toHaveText([/^Bob\s+Calling in 5/]);
	expect(health()).toBe(1);

	// Bob gives it back while Ana is typing to him: the chat is gone with the call, and so is
	// the 5-second timer.
	await field(page).fill('meant for Bob only');
	expect(releaseSlot(seedDb(), slot.id, bob.id, Date.now()).ok).toBe(true);
	await page.clock.fastForward(5_000);
	await expect(field(page)).toHaveCount(0);
	await expect(log(page)).toHaveCount(0);

	// Another friend claims it, and the page next asks 15 seconds on: a new chat, and what she
	// typed to Bob went with the old one. The claim comes before that turn, not after it: the
	// clock is never moved on while a turn's requests are out. A 15-second jump then would fire
	// the 5-second limit on `/health` (the page clock drives `AbortSignal.timeout`) on a request
	// a few milliseconds old, and the turn due meanwhile is skipped as one is still running.
	const niko = seedUser({ displayName: 'Niko', phone: '+15550103' });
	befriend(ana, niko);
	expect(claimSlot(seedDb(), slot.id, niko.id, Date.now()).ok).toBe(true);
	asked = [];
	await page.clock.fastForward(14_999);
	expect(asked).toEqual([]);
	await page.clock.fastForward(1);
	await expect(title(page)).toHaveText(`Niko will call you ${betweenAndDay(slot)}`);
	expect(health()).toBe(1);
	await expect(field(page)).toHaveValue('');
	expect(loads).toBe(0);
});

test('a line typed on one call is not carried to another', async ({ page, context }) => {
	const { ana, bob } = anaAndBob();
	const first = seedCall(ana, bob);
	const second = seedCall(ana, bob, { startsAt: tomorrowAt(20) });
	await signIn(context, ana);
	await page.goto(`/slots/${first.id}`);
	await hydrated(page);
	let loads = 0;
	page.on('load', () => loads++);
	await field(page).fill('for the first call');

	// To the other call within the page, as a link there would go (no page has one yet).
	await page.evaluate((id) => {
		const link = document.createElement('a');
		link.href = `/slots/${id}`;
		link.textContent = 'The other call';
		document.querySelector('main')!.append(link);
	}, second.id);
	await page.getByRole('link', { name: 'The other call' }).click();

	await expect(page).toHaveURL(`/slots/${second.id}`);
	await expect(field(page)).toHaveValue('');
	expect(loads).toBe(0);
});

test('the 51st message is one line more on screen, and no other line is written again', async ({
	page,
	context
}) => {
	const { ana, bob } = anaAndBob();
	const slot = seedCall(ana, bob);
	const claimed = claimedAt(slot);
	for (let line = 1; line <= 50; line++) {
		seedMessage(slot, bob, { body: `line ${line} of the chat`, at: claimed + line });
	}
	await signIn(context, ana);
	await openWithClockStopped(page, `/slots/${slot.id}`);
	await expect(lines(page)).toHaveCount(50);
	// Every change to the list from here on, sorted: lines added, lines taken away, anything else.
	await log(page).evaluate((list) => {
		const seen = { added: 0, removed: 0, other: 0 };
		Object.assign(window, { seen });
		const ol = list.querySelector('ol')!;
		// Not the comments Svelte marks its blocks with: they are not drawn or read out.
		const counts = (node: Node) =>
			node.nodeType === Node.ELEMENT_NODE ||
			(node.nodeType === Node.TEXT_NODE && !!node.textContent?.trim());
		new MutationObserver((records) => {
			for (const record of records) {
				if (record.type !== 'childList' || record.target !== ol) {
					seen.other++;
					continue;
				}
				for (const node of record.addedNodes) {
					if (node.nodeName === 'LI') seen.added++;
					else if (counts(node)) seen.other++;
				}
				for (const node of record.removedNodes) {
					if (node.nodeName === 'LI') seen.removed++;
					else if (counts(node)) seen.other++;
				}
			}
		}).observe(ol, { childList: true, subtree: true, characterData: true });
	});

	seedMessage(slot, bob, { body: 'line 51 of the chat', at: claimed + 51 });
	await page.clock.fastForward(5_000);
	await expect(lines(page).last()).toContainText('line 51 of the chat');

	// The newest 50 are listed: the oldest goes at the top, the new one comes at the end, and
	// the 49 between are left exactly as they were (a screen reader reads out only the new one).
	await expect(lines(page).first()).toContainText('line 2 of the chat');
	expect(await page.evaluate(() => (window as unknown as { seen: object }).seen)).toEqual({
		added: 1,
		removed: 1,
		other: 0
	});
});

test('a name ending in a direction override turns neither the time nor the words after it', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob', phone: '+15550101' });
	befriend(ana, bob);
	const mira = mutualFriend(ana, bob, 'Mira');
	// Names stored before #42, which cleans them when they are saved now: written past it.
	for (const person of [bob, mira]) {
		seedDb()
			.update(users)
			.set({ displayName: person.displayName + '\u202e' })
			.where(eq(users.id, person.id))
			.run();
		const stored = seedDb().select().from(users).where(eq(users.id, person.id)).get();
		expect(stored?.displayName).toMatch(/\u202e$/u);
	}
	const slot = seedCall(ana, bob, { openedAt: Date.now() - MINUTE_MS });
	const claimed = claimedAt(slot);
	seedMessage(slot, bob, { body: 'see you soon', at: claimed + 1000 });
	expect(joinSlot(seedDb(), slot.id, mira.id, claimed + 2000).ok).toBe(true);
	await signIn(context, ana);
	await page.goto(`/slots/${slot.id}`);
	await expect(lines(page)).toHaveCount(2);

	// Left to right: the name, the message, then the time, its digits in their order.
	const drawn = await lines(page)
		.first()
		.evaluate((line) => {
			const box = (element: Element) => element.getBoundingClientRect();
			const time = line.querySelector('time')!;
			const text = time.firstChild as Text;
			const at = (index: number) => {
				const range = document.createRange();
				range.setStart(text, index);
				range.setEnd(text, index + 1);
				return range.getBoundingClientRect().left;
			};
			const first = text.data.search(/\d/);
			return {
				name: box(line.querySelector('.who')!),
				body: box(line.querySelector('[dir="auto"]')!),
				time: box(time),
				digitsInOrder: at(first) < at(first + 1) && at(first + 1) < at(first + 3)
			};
		});
	expect(drawn.digitsInOrder).toBe(true);
	expect(drawn.name.right).toBeLessThanOrEqual(drawn.body.left);
	expect(drawn.body.right).toBeLessThanOrEqual(drawn.time.left);

	// The joined line reads "Mira joined", the word after the name the right way round.
	const joined = await lines(page)
		.nth(1)
		.evaluate((line) => {
			const name = line.querySelector('bdi')!;
			const text = name.nextSibling as Text;
			const at = (index: number) => {
				const range = document.createRange();
				range.setStart(text, index);
				range.setEnd(text, index + 1);
				return range.getBoundingClientRect().left;
			};
			const j = text.data.indexOf('j');
			return {
				inOrder: at(j) < at(j + 5),
				after: name.getBoundingClientRect().right <= at(j)
			};
		});
	expect(joined).toEqual({ inOrder: true, after: true });
});

test.describe('on a phone', () => {
	test.use({ viewport: { width: 375, height: 667 } });

	test('a long message and a long name fit, a message is shown as text, and the call buttons stay on screen', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
		const bob = seedUser({ displayName: 'B'.repeat(40), phone: '+15550101' });
		befriend(ana, bob);
		const slot = seedCall(ana, bob);
		const claimed = claimedAt(slot);
		const markup = '<b>bold</b> <script>alert(1)</script> https://example.com/a?b=c&d';
		seedMessage(slot, bob, { body: 'x'.repeat(500), at: claimed + 1 });
		seedMessage(slot, ana, { body: 'y'.repeat(500), at: claimed + 2 });
		// Made by hand: the field cannot type a line break.
		seedMessage(slot, ana, { body: `one${'\n'.repeat(40)}two`, at: claimed + 3 });
		seedMessage(slot, bob, { body: `first line\nsecond line\n${markup}`, at: claimed + 4 });
		await signIn(context, ana);
		await page.goto(`/slots/${slot.id}`);
		await hydrated(page);

		expect(await overflowing(page)).toEqual([]);
		// The way to reach Bob is still on screen above the chat, and the field is too.
		await expect(page.getByRole('link', { name: `WhatsApp ${'B'.repeat(40)}` })).toBeInViewport();
		await expect(field(page)).toBeInViewport();
		// Text and nothing else: no element was made of it, and no link.
		await expect(lines(page).last()).toContainText(markup);
		await expect(log(page).locator('a, b, script')).toHaveCount(0);
		const body = lines(page).last().locator('[dir="auto"]');
		expect(await body.evaluate((element) => element.textContent)).toBe(
			`first line\nsecond line\n${markup}`
		);
		// Its line breaks are drawn as spaces: forty of them leave a bubble of one line.
		await expect(lines(page).nth(2)).toHaveText(/one two\s+\d\d:\d\d$/, { useInnerText: true });
		expect((await lines(page).nth(2).boundingBox())!.height).toBeLessThan(48);
	});

	test('a tap into a field half under the bar brings it and Send clear of the bar', async ({
		browser
	}) => {
		const { ana, bob } = anaAndBob();
		const mira = mutualFriend(ana, bob, 'Mira');
		// The owner's page of a call with a joiner is the tallest card there is: at this height the
		// chat is wholly below the bar when the page opens.
		const slot = seedCall(ana, bob, { note: 'walking the dog', joiners: [mira.id] });
		for (let line = 1; line <= 6; line++) {
			seedMessage(slot, bob, { body: `line ${line}`, at: claimedAt(slot) + line * 1000 });
		}
		const page = await openAs(browser, ana, `/slots/${slot.id}`);
		await hydrated(page);
		expect(await underPoint(page, send(page))).not.toBe('Send');

		// Scrolled until only the top of the field shows above the bar, which a tap there hits.
		// Taps at a point scroll nothing themselves (a locator's `click()` would).
		await tapFieldUnderTheBar(page, 15);

		await expect(field(page)).toBeFocused();
		await expect.poll(() => underPoint(page, send(page))).toBe('Send');
		await expect.poll(() => underPoint(page, field(page))).toBe('Message');
		await expect(lines(page).last()).toBeInViewport();
		// A tap on Send's middle lands on it: here it sends an empty line, which is refused.
		const box = (await send(page).boundingBox())!;
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await expect(refusal(page)).toHaveText('Type a message');
		await page.context().close();
	});

	test('the reason a message was not sent is never under the bar', async ({ browser }) => {
		test.slow();
		const { ana, bob } = anaAndBob();
		// The claimer's page of a call with a note and three lines.
		const slot = seedCall(ana, bob, { note: 'walking the dog' });
		for (let line = 1; line <= 3; line++) {
			seedMessage(slot, ana, { body: `line ${line}`, at: claimedAt(slot) + line * 1000 });
		}
		const page = await openAs(browser, bob, `/slots/${slot.id}`);
		await hydrated(page);
		// The post never reaches the server, which gives the longest reason there is.
		let failing = false;
		await page.route(
			(url) => url.search.startsWith('?/say'),
			(route) => (failing ? route.abort() : route.continue())
		);
		const longest = "Catchup didn't answer, so it wasn't sent. Tap again in a moment.";

		// From 640 to 800 high, and 430 for a phone with its keyboard open.
		for (const height of [640, 680, 720, 760, 800, 430]) {
			await page.setViewportSize({ width: 375, height });
			for (const [typed, reason] of [
				['Calling in 5', longest],
				['   ', 'Type a message']
			]) {
				failing = reason === longest;
				await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
				// The worst place for it: the field just above the bar, all of its line below.
				await tapFieldUnderTheBar(page, 15);
				await expect(field(page)).toBeFocused();
				await page.keyboard.press('ControlOrMeta+A');
				await page.keyboard.type(typed);
				const posted = page.waitForRequest((request) => request.url().includes('?/say'));
				await page.keyboard.press('Enter');

				// Answered first, then read: while a post is on its way the line shows the last reason
				// the server gave (here the same words as this one), and the next post would be dropped.
				// Send is switched off from before the request leaves until the answer is on the page.
				await posted;
				await expect(send(page)).not.toHaveAttribute('aria-disabled');
				await expect(refusal(page)).toHaveText(reason);
				const where = `${reason} at ${height}`;
				await expect.poll(() => hiddenLetters(page), { message: where }).toEqual([]);
				expect(await underPoint(page, field(page)), where).toBe('Message');
				expect(await underPoint(page, send(page)), where).toBe('Send');
			}
		}
		expect(written(slot, ana)).toEqual(['line 1', 'line 2', 'line 3']);
		await page.context().close();
	});
});

/**
 * What a tap on the middle of `target` would land on: "Send", "Message" (the field), or the text
 * of whatever lies over it ("nothing" off screen).
 */
async function underPoint(page: Page, target: Locator): Promise<string> {
	return target.evaluate((element) => {
		const { left, top, width, height } = element.getBoundingClientRect();
		const hit = document.elementFromPoint(left + width / 2, top + height / 2);
		if (hit === element) return element instanceof HTMLInputElement ? 'Message' : 'Send';
		return hit?.textContent?.trim() || 'nothing';
	});
}

/**
 * Scrolls the page until the field's top `showing` pixels are above the bottom bar (as far as the
 * page goes), then taps there at a point, as a finger would: nothing is scrolled by the tap.
 */
async function tapFieldUnderTheBar(page: Page, showing: number): Promise<void> {
	const top = await field(page).evaluate((input, showing) => {
		const bar = document.querySelector('nav[aria-label="Main"]')!.parentElement!;
		const gap = input.getBoundingClientRect().top - bar.getBoundingClientRect().top + showing;
		window.scrollBy({ top: gap, behavior: 'instant' });
		return input.getBoundingClientRect().top;
	}, showing);
	const box = (await field(page).boundingBox())!;
	await page.mouse.click(box.x + 24, Math.max(top, 0) + Math.min(7, showing / 2));
}

/** The letters of the line under the field that something else is drawn over, or that are off screen. */
async function hiddenLetters(page: Page): Promise<string[]> {
	return refusal(page).evaluate((line) => {
		const text = line.firstChild;
		if (!(text instanceof Text)) return ['no text'];
		const hidden: string[] = [];
		for (let index = 0; index < text.length; index++) {
			if (!text.data[index].trim()) continue;
			const range = document.createRange();
			range.setStart(text, index);
			range.setEnd(text, index + 1);
			const { left, top, width, height } = range.getBoundingClientRect();
			const hit = document.elementFromPoint(left + width / 2, top + height / 2);
			if (hit !== line) hidden.push(`${index}:${text.data[index]}`);
		}
		return hidden;
	});
}
