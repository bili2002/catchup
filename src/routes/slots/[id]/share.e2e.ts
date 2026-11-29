import { expect, test, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { listMessages } from '#lib/server/chat/index.ts';
import { slots, type Slot, type User } from '#lib/server/db/schema.ts';
import { areFriends, listFriends, removeFriendship } from '#lib/server/friends/index.ts';
import { rotateInviteToken, signUp } from '#lib/server/friends/invites.ts';
import { newId } from '#lib/server/ids.ts';
import { closeToMutuals, joinSlot, releaseSlot } from '#lib/server/slots/index.ts';
import { joinersOf } from '#lib/server/slots/seats.ts';
import { formatTime, formatTimeRange } from '#lib/time.ts';
import { fillJoinForm, PASSWORD, tapAndWait, uniqueUsername } from '../../../../e2e/accounts.ts';
import { hydrated } from '../../../../e2e/hydration.ts';
import {
	befriend,
	FIXTURE_PASSWORD,
	seedDb,
	seedMessage,
	seedSlot,
	seedUser,
	signIn
} from '../../../../e2e/seed.ts';
import { dayPhrase } from './slot-page.ts';
import { postAction, tomorrowAt } from './slot-test-helpers.ts';

// A slot shared into a chat: `/slots/<id>?via=<the sharer's invite token>`.
//
// No test here opens an invite link that leads nowhere (see THE BAD-LINK BUDGET in
// e2e/hydration.ts): a shared link whose token is nobody's goes to /welcome, never to /join.

// The times on the page are in the browser's zone: pin it, so the expected text can be worked out.
test.use({ timezoneId: 'UTC' });

const HOUR_MS = 60 * 60 * 1000;
const GONE = "That one's gone";
const NOTE = 'walking the dog';
/**
 * Names for the tests that look for a name's absence in a page's source. That source also holds
 * random ids, tokens and hashed file names, in which three letters like "Ana" turn up by chance
 * now and then; these cannot.
 */
const ANA = 'Ana Shares-A-Slot';
const NIKO = 'Niko Posts-Another';

/** An open slot of `owner`'s, tomorrow from 18:00 to 19:00, with the note (`null` for none). */
function seedOpenSlot(owner: User, note: string | null = NOTE): Slot {
	return seedSlot(owner, { note: note ?? undefined, startsAt: tomorrowAt(18) });
}

/**
 * "18:00–19:00 tomorrow": how a page words the time of a slot, worked out when the test asks, so
 * that a run across midnight (when "tomorrow" becomes "today") expects what the page then says.
 */
function when(slot: Slot, myTime = ''): string {
	const range = formatTimeRange(slot.startsAt, slot.endsAt, 'UTC');
	return `${range}${myTime} ${dayPhrase(slot.startsAt, 'UTC', Date.now())}`;
}

/** A slot of `owner`'s that ended an hour ago. */
function seedEndedSlot(owner: User): Slot {
	return seedSlot(owner, {
		note: NOTE,
		startsAt: Date.now() - 2 * HOUR_MS,
		endsAt: Date.now() - HOUR_MS
	});
}

function stored(slot: Slot): Slot {
	return seedDb().select().from(slots).where(eq(slots.id, slot.id)).get()!;
}

function title(page: Page) {
	return page.getByRole('heading', { level: 1 });
}

function sharedLink(slotId: string, token: string): string {
	return `/slots/${slotId}?via=${token}`;
}

/** The `content` of a `<meta>` tag in a page's source, or `null` when the tag is not there. */
function meta(html: string, name: string): string | null {
	return new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(html)?.[1] ?? null;
}

function count(text: string, part: string): number {
	return text.split(part).length - 1;
}

/** The lines of a screen's text, in an order that does not depend on where they stand. */
function lines(text: string): string[] {
	return text
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
		.sort();
}

test.describe('what a chat app fetches to draw the preview (signed out, a plain GET)', () => {
	test('a shared link to an open slot has the card: who is free, the note, a picture, no time', async ({
		request,
		baseURL
	}) => {
		const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
		const slot = seedOpenSlot(ana);

		const response = await request.get(sharedLink(slot.id, ana.inviteToken));

		// The fetch was sent on to Ana's join screen, which carries the card.
		expect(response.status()).toBe(200);
		const landed = new URL(response.url());
		expect(landed.pathname).toBe(`/join/${ana.inviteToken}`);
		expect(landed.searchParams.get('next')).toBe(`/slots/${slot.id}`);

		const html = await response.text();
		expect(meta(html, 'og:title')).toBe('Ana is free for a call');
		expect(meta(html, 'og:description')).toBe(`Tap to grab it · “${NOTE}”`);
		expect(meta(html, 'og:image')).toBe(`${baseURL}/og.png`);
		expect(meta(html, 'og:site_name')).toBe('Catchup');
		expect(meta(html, 'twitter:card')).toBe('summary_large_image');
		// The address is not repeated in a tag: it carries Ana's invite token.
		expect(meta(html, 'og:url')).toBeNull();

		// The card is all the page has of the slot: the note and the title once in a tag and once
		// in the page's data, and neither the times nor Ana's number anywhere.
		expect(count(html, NOTE)).toBe(2);
		expect(count(html, 'Ana is free for a call')).toBe(2);
		for (const absent of [
			formatTime(slot.startsAt, 'UTC'),
			formatTime(slot.endsAt, 'UTC'),
			String(slot.startsAt),
			String(slot.endsAt),
			'15550100',
			ana.id
		]) {
			expect(html, absent).not.toContain(absent);
		}

		// Fetching it connected nobody and took nothing.
		expect(listFriends(seedDb(), ana.id)).toEqual([]);
		expect(stored(slot)).toMatchObject({ status: 'open', claimedBy: null });
	});

	test('a slot without a note says only "Tap to grab it"', async ({ request }) => {
		const ana = seedUser({ displayName: 'Ana' });
		const slot = seedOpenSlot(ana, null);

		const html = await (await request.get(sharedLink(slot.id, ana.inviteToken))).text();

		expect(meta(html, 'og:title')).toBe('Ana is free for a call');
		expect(meta(html, 'og:description')).toBe('Tap to grab it');
	});

	test('the picture the card points at is there, for anyone, and small', async ({ request }) => {
		const response = await request.get('/og.png');

		expect(response.status()).toBe(200);
		expect(response.headers()['content-type']).toBe('image/png');
		const picture = await response.body();
		expect(picture.subarray(1, 4).toString('latin1')).toBe('PNG');
		// Chat apps drop a preview picture that is too heavy.
		expect(picture.length).toBeLessThan(300_000);
	});

	test('without a `via` that is somebody’s current token there is no card, only the welcome page', async ({
		request
	}) => {
		const ana = seedUser({ displayName: ANA });
		const slot = seedOpenSlot(ana);
		const shared = ana.inviteToken;

		const before = await request.get(sharedLink(slot.id, shared), { maxRedirects: 0 });
		expect(before.status()).toBe(303);
		expect(before.headers().location).toBe(`/join/${shared}?next=%2Fslots%2F${slot.id}`);

		// Ana gets a new invite link: the one in the chat stops working.
		rotateInviteToken(seedDb(), ana.id);

		const pages: string[] = [];
		for (const path of [
			`/slots/${slot.id}`,
			`/slots/${slot.id}?via=`,
			`/slots/${slot.id}?via=not-a-token`,
			sharedLink(slot.id, shared),
			// A person's id is not their token.
			sharedLink(slot.id, ana.id),
			sharedLink(newId(), shared)
		]) {
			const sent = await request.get(path, { maxRedirects: 0 });
			expect(sent.status(), path).toBe(303);
			expect(sent.headers().location, path).toBe('/welcome');

			const response = await request.get(path);
			expect(new URL(response.url()).pathname, path).toBe('/welcome');
			const html = await response.text();
			expect(html, path).not.toContain('og:title');
			expect(html, path).not.toContain(ANA);
			expect(html, path).not.toContain(NOTE);
			pages.push(html);
		}
		// One answer for all of them, to the byte.
		expect(new Set(pages).size).toBe(1);
	});

	test('a claimed, an ended, a cancelled, a missing and another person’s slot give the very same page', async ({
		request
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		const niko = seedUser({ displayName: NIKO });
		befriend(ana, bob);
		const ids = {
			claimed: seedSlot(ana, { note: NOTE, startsAt: tomorrowAt(9), claimedBy: bob.id }).id,
			ended: seedEndedSlot(ana).id,
			cancelled: seedSlot(ana, { note: NOTE, startsAt: tomorrowAt(11), status: 'cancelled' }).id,
			missing: newId(),
			// Niko's open slot under Ana's link: not hers to show.
			anothers: seedOpenSlot(niko).id,
			// Ana's calls with Bob that mutual friends may join, that one joined, and that are full.
			...idsOf(seedGroupCalls(ana, bob, tomorrowAt(13)))
		};

		const pages = new Map<string, string>();
		for (const [state, id] of Object.entries(ids)) {
			const response = await request.get(sharedLink(id, ana.inviteToken));
			const landed = new URL(response.url());
			expect(landed.pathname, state).toBe(`/join/${ana.inviteToken}`);
			expect(landed.searchParams.get('next'), state).toBe(`/slots/${id}`);

			const html = await response.text();
			expect(html, state).not.toContain('og:');
			expect(html, state).not.toContain('twitter:');
			expect(html, state).not.toContain(NOTE);
			expect(html, state).not.toContain(NIKO);
			// The slot's id (in `next`) is the one thing that differs from page to page.
			pages.set(state, html.replaceAll(id, 'SLOT'));
		}

		const [first, ...others] = [...pages.values()];
		expect(first).toContain('SLOT');
		for (const other of others) expect(other).toBe(first);
	});
});

test('a signed-out visitor opens a shared link, joins, lands on the slot and claims it', async ({
	page
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const slot = seedOpenSlot(ana);

	// What Ana's plain invite link shows, to compare with.
	await page.goto(`/join/${ana.inviteToken}`);
	await hydrated(page);
	const invitation = await page.getByRole('main').innerText();

	await page.goto(sharedLink(slot.id, ana.inviteToken));

	// The join screen, with the words of the invite link and no others: nothing of the slot.
	await expect(page).toHaveURL(
		(url) =>
			url.pathname === `/join/${ana.inviteToken}` &&
			url.searchParams.get('next') === `/slots/${slot.id}`
	);
	await expect(title(page)).toHaveText('Ana invited you');
	const shown = await page.getByRole('main').innerText();
	expect(lines(shown)).toEqual(lines(invitation));
	// One thing is moved: someone who joined before reads how to get in before the name field,
	// where the invite link has it at the bottom.
	expect(invitation.indexOf('Your name')).toBeLessThan(invitation.indexOf('Already joined?'));
	expect(shown.indexOf('Already joined?')).toBeGreaterThan(-1);
	expect(shown.indexOf('Already joined?')).toBeLessThan(shown.indexOf('Your name'));
	// Opening it connected nobody.
	expect(listFriends(seedDb(), ana.id)).toEqual([]);

	await fillJoinForm(page, 'Mira');
	await tapAndWait(page, page.getByRole('button', { name: 'Join' }));

	// On the slot, ready to claim; the token is no longer in the address.
	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(title(page)).toHaveText(`Ana is free ${when(slot)}`);
	await expect(page.getByText(NOTE, { exact: true })).toBeVisible();
	const [mira] = listFriends(seedDb(), ana.id);
	expect(mira.displayName).toBe('Mira');

	await page.getByRole('button', { name: 'Claim this call' }).click();

	await expect(title(page)).toContainText("It's yours — call Ana");
	expect(stored(slot)).toMatchObject({ status: 'claimed', claimedBy: mira.id });
});

test('a link to a slot that is over still lets a newcomer in, and says the slot is gone', async ({
	page
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const ended = seedEndedSlot(ana);
	// As the hourly clean-up leaves it: no row at all.
	seedDb().delete(slots).where(eq(slots.id, ended.id)).run();

	await page.goto(sharedLink(ended.id, ana.inviteToken));
	await hydrated(page);
	await expect(title(page)).toHaveText('Ana invited you');
	await fillJoinForm(page, 'Teo');
	await tapAndWait(page, page.getByRole('button', { name: 'Join' }));

	await expect(page).toHaveURL(`/slots/${ended.id}`);
	await expect(title(page)).toHaveText(GONE);
	await expect(page.getByRole('link', { name: 'See who else is free' })).toBeVisible();
	expect(listFriends(seedDb(), ana.id).map((friend) => friend.displayName)).toEqual(['Teo']);
});

test('a signed-in person who is not yet a friend connects with one button and sees the slot', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const mira = seedUser({ displayName: 'Mira' });
	const slot = seedOpenSlot(ana);
	await signIn(context, mira);

	await page.goto(sharedLink(slot.id, ana.inviteToken));
	await hydrated(page);

	await expect(title(page)).toHaveText('Ana shared this with you');
	await expect(page).toHaveTitle('Ana shared this with you · Catchup');
	// Who shared it, and nothing of what was shared: not on the page and not in its data.
	const source = await page.content();
	for (const absent of [
		NOTE,
		formatTime(slot.startsAt, 'UTC'),
		String(slot.startsAt),
		'15550100',
		'og:title'
	]) {
		expect(source, absent).not.toContain(absent);
	}
	await expect(page.getByRole('button', { name: 'Claim this call' })).toHaveCount(0);
	// Opening the link connected nobody.
	expect(areFriends(seedDb(), ana.id, mira.id)).toBe(false);

	await page.getByRole('button', { name: 'Connect and view' }).click();

	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(title(page)).toHaveText(`Ana is free ${when(slot)}`);
	await expect(page.getByRole('button', { name: 'Claim this call' })).toBeVisible();
	expect(areFriends(seedDb(), ana.id, mira.id)).toBe(true);
});

test('the offer to connect is the same whatever became of the slot, and leads to "gone" when it is over', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	const mira = seedUser({ displayName: 'Mira' });
	befriend(ana, bob);
	const live = seedOpenSlot(ana);
	const claimed = seedSlot(ana, { startsAt: tomorrowAt(9), claimedBy: bob.id });
	const cancelled = seedSlot(ana, { startsAt: tomorrowAt(11), status: 'cancelled' });
	const ended = seedEndedSlot(ana);
	await signIn(context, mira);

	await page.goto(sharedLink(live.id, ana.inviteToken));
	await expect(title(page)).toHaveText('Ana shared this with you');
	const offer = await page.getByRole('main').innerText();

	for (const id of [claimed.id, cancelled.id, newId(), ended.id]) {
		await page.goto(sharedLink(id, ana.inviteToken));
		await expect(title(page)).toHaveText('Ana shared this with you');
		expect(await page.getByRole('main').innerText()).toBe(offer);
	}

	// Still on the ended one.
	await page.getByRole('button', { name: 'Connect and view' }).click();

	await expect(page).toHaveURL(`/slots/${ended.id}`);
	await expect(title(page)).toHaveText(GONE);
	expect(areFriends(seedDb(), ana.id, mira.id)).toBe(true);
});

test('another person’s token on a slot offers that person’s invitation and shows nothing of the slot', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: ANA });
	const niko = seedUser({ displayName: 'Niko' });
	const mira = seedUser({ displayName: 'Mira' });
	const slot = seedOpenSlot(ana);
	await signIn(context, mira);

	// Ana's slot, with Niko's token.
	await page.goto(sharedLink(slot.id, niko.inviteToken));

	await expect(title(page)).toHaveText('Niko shared this with you');
	const source = await page.content();
	expect(source).not.toContain(ANA);
	expect(source).not.toContain(NOTE);

	await page.getByRole('button', { name: 'Connect and view' }).click();

	// Niko's friend now, as through Niko's own invite link. Ana's slot stays out of sight.
	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(title(page)).toHaveText(GONE);
	expect(await page.content()).not.toContain(NOTE);
	expect(areFriends(seedDb(), niko.id, mira.id)).toBe(true);
	expect(areFriends(seedDb(), ana.id, mira.id)).toBe(false);
});

test('a link shared before its owner got a new invite link connects nobody', async ({
	page,
	context,
	request,
	baseURL
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	const mira = seedUser({ displayName: 'Mira' });
	const slot = seedOpenSlot(ana);
	const shared = ana.inviteToken;
	await signIn(context, mira);
	await page.goto(sharedLink(slot.id, shared));
	await hydrated(page);
	await expect(title(page)).toHaveText('Ana shared this with you');

	// Signed out, the post changes nothing and leads back to the link, which decides again.
	const signedOut = await request.post(`/slots/${slot.id}?/connect`, {
		form: { via: shared },
		headers: { origin: baseURL! }
	});
	expect(await signedOut.json()).toMatchObject({
		type: 'redirect',
		location: `/slots/${slot.id}?via=${shared}`
	});

	rotateInviteToken(seedDb(), ana.id);
	// The page Mira still has open offers a connection the link no longer grants.
	await page.getByRole('button', { name: 'Connect and view' }).click();

	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(title(page)).toHaveText(GONE);
	expect(await page.content()).not.toContain(NOTE);
	expect(areFriends(seedDb(), ana.id, mira.id)).toBe(false);

	// And opened again, the old link is just a slot she may not see.
	await page.goto(sharedLink(slot.id, shared));
	await expect(title(page)).toHaveText(GONE);
});

test('to someone who is not its owner’s friend a slot looks the same whatever became of it, with any `via`; to somebody who signed up and connected with nobody, exactly as to them', async ({
	browser,
	baseURL
}) => {
	// Several hundred requests: every state at every address, twice over.
	test.slow();
	const ana = seedUser({ displayName: ANA, phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob' });
	const niko = seedUser({ displayName: NIKO });
	// An ordinary account that is nobody's friend, and one made on the sign-up page (by the very
	// function, from this process: no sign-up of the server's is spent) that connected with nobody.
	const mira = seedUser({
		displayName: 'Mira',
		username: uniqueUsername('mira'),
		password: FIXTURE_PASSWORD
	});
	const made = await signUp(
		seedDb(),
		{ displayName: 'Mira', credentials: { username: uniqueUsername('mira'), password: PASSWORD } },
		'192.0.2.200',
		Date.now()
	);
	if (!made.ok) throw new Error(`The sign-up was refused: ${made.error.message}`);
	const signedUp = made.value;
	expect(signedUp.isAdmin).toBe(false);
	// Teo was Ana's friend once.
	const teo = seedUser({ displayName: 'Teo' });
	befriend(ana, bob);
	befriend(ana, teo);
	removeFriendship(seedDb(), ana.id, teo.id, Date.now());
	const calls = seedGroupCalls(ana, bob, tomorrowAt(13));
	const chats = seedCallsWithChat(ana, bob, calls.joiners[0], tomorrowAt(13));
	const ids = {
		live: seedOpenSlot(ana).id,
		claimed: seedSlot(ana, { note: NOTE, startsAt: tomorrowAt(9), claimedBy: bob.id }).id,
		cancelled: seedSlot(ana, { note: NOTE, startsAt: tomorrowAt(11), status: 'cancelled' }).id,
		ended: seedEndedSlot(ana).id,
		missing: newId(),
		// Ana's calls with Bob that mutual friends may join, that one joined, and that are full.
		...idsOf(calls),
		// And two in whose chat the people on them have written.
		claimedWithChat: chats.claimedWithChat.id,
		joinedWithChat: chats.joinedWithChat.id
	};
	const replaced = ana.inviteToken;
	const current = rotateInviteToken(seedDb(), ana.id);
	const never = [
		NOTE,
		'15550100',
		'og:',
		formatTime(tomorrowAt(18), 'UTC'),
		replaced,
		...OF_A_CHAT
	];

	/**
	 * Every answer a viewer got, with what is their own (name, username, id, token) written out of
	 * it, so that two viewers' answers can be compared to the byte.
	 */
	const answersOf = new Map<string, string[]>();

	for (const viewer of [mira, teo, signedUp]) {
		const context = await browser.newContext({ timezoneId: 'UTC' });
		await signIn(context, viewer);
		const answers: string[] = [];
		answersOf.set(viewer.id, answers);
		const ownWritten = (text: string) =>
			[viewer.inviteToken, viewer.id, viewer.username ?? 'no username'].reduce(
				(written, own) => written.replaceAll(own, 'OWN'),
				text
			);

		/** The page and the data behind it (what the app fetches when it moves between pages). */
		const fetched = async (id: string, query: string) => {
			const where = `${viewer.displayName} ${id} ${query}`;
			const page = await context.request.get(`/slots/${id}${query}`);
			expect(page.status(), where).toBe(200);
			expect(new URL(page.url()).pathname, where).toBe(`/slots/${id}`);
			const data = await context.request.get(`/slots/${id}/__data.json${query}`);
			expect(data.status(), where).toBe(200);
			return {
				html: (await page.text()).replaceAll(id, 'SLOT'),
				data: (await data.text()).replaceAll(id, 'SLOT')
			};
		};

		// A `via` that offers nothing: none, an empty one, nobody's token, Ana's replaced one,
		// Ana's id, and the viewer's own. One answer for all of them and for every state, to the
		// byte: the answer without a `via`, which tells nothing of the slot.
		const gone = { html: new Set<string>(), data: new Set<string>() };
		for (const id of Object.values(ids)) {
			for (const query of [
				'',
				'?via=',
				'?via=not-a-token',
				`?via=${replaced}`,
				`?via=${ana.id}`,
				`?via=${viewer.inviteToken}`,
				// The flags the group actions leave in the address earn nothing here either.
				'?full=1',
				'?left=1',
				'?kept=1',
				'?changed=1'
			]) {
				const { html, data } = await fetched(id, query);
				expect(html, query).toContain(GONE);
				for (const absent of [...never, ANA, 'shared this with you', 'sharedBy', current]) {
					expect(html, `${query} ${absent}`).not.toContain(absent);
					expect(data, `${query} ${absent}`).not.toContain(absent);
				}
				gone.html.add(html);
				gone.data.add(data);
				answers.push(ownWritten(html), ownWritten(data));
			}
		}
		expect(gone.html.size).toBe(1);
		expect(gone.data.size).toBe(1);

		// A `via` that does offer something: Ana's current token, and Niko's on Ana's slots. One
		// answer per token for every state, to the byte: who shared, and nothing of the slot.
		for (const [token, sharer, stranger] of [
			[current, ANA, NIKO],
			[niko.inviteToken, NIKO, ANA]
		]) {
			const offer = { html: new Set<string>(), data: new Set<string>() };
			for (const id of Object.values(ids)) {
				const { html, data } = await fetched(id, `?via=${token}`);
				expect(html, sharer).toContain(`${sharer} shared this with you`);
				expect(html, sharer).not.toContain(GONE);
				expect(data, sharer).toContain('sharedBy');
				for (const absent of [...never, stranger]) {
					expect(html, `${sharer} ${absent}`).not.toContain(absent);
					expect(data, `${sharer} ${absent}`).not.toContain(absent);
				}
				// The token is in the page once, in the form that posts it back, and not in the data.
				expect(count(html, token), sharer).toBe(1);
				expect(data, sharer).not.toContain(token);
				offer.html.add(html);
				offer.data.add(data);
				answers.push(ownWritten(html), ownWritten(data));
			}
			expect(offer.html.size, sharer).toBe(1);
			expect(offer.data.size, sharer).toBe(1);
		}

		// Writing to a chat from here is answered as on a slot that was never there, and writes
		// nothing.
		for (const id of Object.values(ids)) {
			expect(
				await postAction(context.request, `/slots/${id}?/say`, baseURL!, { body: SAID_FROM_OFF }),
				`${viewer.displayName} ${id}`
			).toBe(`/slots/${id}`);
		}

		// All those looks connected nobody.
		expect(listFriends(seedDb(), viewer.id)).toEqual([]);
		await context.close();
	}
	// Signed up and connected with nobody is a non-friend like any other, to the byte.
	expect(answersOf.get(signedUp.id)).toEqual(answersOf.get(mira.id));
	expect(saidIn(chats.claimedWithChat, ana)).toEqual([SAID_BY_OWNER, SAID_BY_CLAIMER]);
	expect(saidIn(chats.joinedWithChat, ana)).toEqual([
		SAID_BY_OWNER,
		SAID_BY_CLAIMER,
		SAID_BY_JOINER
	]);
});

test('a friend who opens the shared link gets the slot as always, and the token goes nowhere', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	const slot = seedOpenSlot(ana);
	await signIn(context, bob);

	await page.goto(sharedLink(slot.id, ana.inviteToken));
	await hydrated(page);

	await expect(title(page)).toHaveText(`Ana is free ${when(slot)}`);
	await expect(page.getByRole('button', { name: 'Connect and view' })).toHaveCount(0);
	// Sharing is the owner's: a friend gets no button for it.
	await expect(page.getByRole('button', { name: 'Share' })).toHaveCount(0);

	await page.getByRole('button', { name: 'Claim this call' }).click();

	// The claim leads back to the page without the `via`.
	await expect(page).toHaveURL(`/slots/${slot.id}`);
	await expect(title(page)).toContainText("It's yours — call Ana");
	// The link that leaves the site tells WhatsApp nothing about where it was tapped.
	await expect(page.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('rel', 'noreferrer');
	// Ana's invite token is hers to hand out: it is not in what a friend's page was sent.
	expect(await page.content()).not.toContain(ana.inviteToken);
});

test.describe('the owner shares an open slot', () => {
	test.beforeEach(async ({ context, page }) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		// No share sheet, as on a desktop browser: the clipboard is next in line.
		await page.addInitScript(() => Object.defineProperty(navigator, 'share', { value: undefined }));
	});

	test('the button copies one sentence and the link; straight after posting it is the main button', async ({
		page,
		context,
		baseURL
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		// Abidjan's clocks are on UTC all year, as Ana's browser is here; Mira's zone is not known.
		const bob = seedUser({ displayName: 'Bob', tz: 'Africa/Abidjan' });
		const mira = seedUser({ displayName: 'Mira' });
		befriend(ana, bob);
		befriend(ana, mira);
		const slot = seedOpenSlot(ana);
		await signIn(context, ana);

		await page.goto(`/slots/${slot.id}`);
		await hydrated(page);

		const link = `${baseURL}/slots/${slot.id}?via=${ana.inviteToken}`;
		const share = page.getByRole('button', { name: 'Share' });
		// The button is all there is: the link is not printed, and no line explains it.
		await expect(share).toBeVisible();
		await expect(page.getByText(ana.inviteToken)).toHaveCount(0);
		await expect(page.getByText('Anyone who opens this link')).toHaveCount(0);
		await expect(share).not.toHaveClass(/btn-primary/);

		await share.click();

		await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
			`I'm free ${when(slot)} if anyone fancies a call ${link}`
		);

		// As the post screen sends the owner here.
		await page.goto(`/slots/${slot.id}?posted=1`);
		await expect(title(page)).toHaveText(`You're free ${when(slot)}`);
		await expect(page.getByRole('button', { name: 'Share' })).toHaveClass(/btn-primary/);
	});

	test('the sentence says "my time" when a friend’s clock shows another time', async ({
		page,
		context,
		baseURL
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob', tz: 'America/New_York' });
		befriend(ana, bob);
		const slot = seedOpenSlot(ana, null);
		await signIn(context, ana);

		await page.goto(`/slots/${slot.id}`);
		await hydrated(page);
		await page.getByRole('button', { name: 'Share' }).click();

		await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
			`I'm free ${when(slot, ' my time')} if anyone fancies a call ` +
				`${baseURL}/slots/${slot.id}?via=${ana.inviteToken}`
		);
	});

	test('a slot a friend holds has no share button, and `?posted=1` typed by a friend does nothing', async ({
		page,
		context,
		browser
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, bob);
		const open = seedOpenSlot(ana);
		const claimed = seedSlot(ana, { startsAt: tomorrowAt(9), claimedBy: bob.id });
		await signIn(context, ana);

		await page.goto(`/slots/${claimed.id}?posted=1`);
		await expect(title(page)).toContainText('Bob will call you');
		await expect(page.getByRole('button', { name: 'Share' })).toHaveCount(0);
		// With nothing to share, Ana's own token is not sent to her page either.
		expect(await page.content()).not.toContain(ana.inviteToken);

		const bobContext = await browser.newContext({ timezoneId: 'UTC' });
		await signIn(bobContext, bob);
		const bobPage = await bobContext.newPage();
		await bobPage.goto(`/slots/${open.id}?posted=1`);
		await expect(title(bobPage)).toHaveText(`Ana is free ${when(open)}`);
		await expect(bobPage.getByRole('button', { name: 'Share' })).toHaveCount(0);
		expect(await bobPage.content()).not.toContain(ana.inviteToken);
		await bobContext.close();
	});
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('"Connect and view" posts the form and comes back to the slot', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		const mira = seedUser({ displayName: 'Mira' });
		const slot = seedOpenSlot(ana);
		await signIn(context, mira);

		await page.goto(sharedLink(slot.id, ana.inviteToken));
		await expect(title(page)).toHaveText('Ana shared this with you');
		expect(areFriends(seedDb(), ana.id, mira.id)).toBe(false);

		await page.getByRole('button', { name: 'Connect and view' }).click();

		await expect(page).toHaveURL(`/slots/${slot.id}`);
		await expect(title(page)).toHaveText(`Ana is free ${when(slot)}`);
		await expect(page.getByRole('button', { name: 'Claim this call' })).toBeVisible();
		expect(areFriends(seedDb(), ana.id, mira.id)).toBe(true);
	});
});

/**
 * Names for the people of a group call, for the tests that look for their absence in a page's
 * source (see `ANA` at the top for why they are long).
 */
const BOB = 'Bob Claims-The-Call';
const JOINERS = [
	'Mira Joins-It-First',
	'Teo Joins-It-Second',
	'Mira Joins-It-Third',
	'Teo Joins-It-Fourth'
];

/**
 * Three more calls of `owner`'s with `claimer`, all starting at `startsAt` and all with the note:
 * one `opened` to the friends the two share, one such a friend `joined`, and one that is `full`
 * (four joined, which with the two makes six). `joiners` are those four friends of both, the
 * first of them the one on the `joined` call. Seeded after befriending, as the rules would have
 * required; each joiner has a phone number of their own.
 */
function seedGroupCalls(owner: User, claimer: User, startsAt: number) {
	const joiners = JOINERS.map((displayName, at) =>
		seedUser({ displayName, phone: `+1555010${at + 2}` })
	);
	for (const joiner of joiners) {
		befriend(owner, joiner);
		befriend(claimer, joiner);
	}
	const call = { note: NOTE, startsAt, claimedBy: claimer.id };
	return {
		joiners,
		opened: seedSlot(owner, { ...call, openedAt: Date.now() }),
		joined: seedSlot(owner, { ...call, joiners: [joiners[0].id] }),
		full: seedSlot(owner, { ...call, joiners: joiners.map((joiner) => joiner.id) })
	};
}

/** The three calls' ids by state, to add to a test's list of slot states. */
function idsOf(calls: ReturnType<typeof seedGroupCalls>) {
	return { opened: calls.opened.id, joined: calls.joined.id, full: calls.full.id };
}

/**
 * What the people on a call wrote in its chat, for the tests that look for the absence of every
 * word of it (long, for the reason given at `ANA`), and what someone off the call tries to add.
 */
const SAID_BY_OWNER = 'Ringing-you-from-the-kitchen-in-five-minutes';
const SAID_BY_CLAIMER = 'Give-me-ten-I-am-still-walking-home-with-it';
const SAID_BY_JOINER = 'Add-me-in-once-the-two-of-you-have-started';
const SAID_FROM_OFF = 'Written-by-somebody-who-is-not-on-this-call';

/**
 * Nothing of a chat may reach someone who is not on its call: no word of it, and none of the
 * names its data goes by (`chat` itself as the page's data has it, in the page and when fetched).
 * A test below checks that these are indeed what the page of someone on the call holds.
 */
const OF_A_CHAT = [
	SAID_BY_OWNER,
	SAID_BY_CLAIMER,
	SAID_BY_JOINER,
	SAID_FROM_OFF,
	'authorName',
	'joinedName',
	'chat:{',
	'"chat"'
];

/**
 * Two more calls of `owner`'s with `claimer`, at `startsAt` and with the note, in whose chats the
 * people on them have written: one between the two (`claimedWithChat`), and one that `joiner`, a
 * friend of both, joined after its first line (`joinedWithChat`), so that the chat as its owner
 * reads it has a "joined" line too.
 */
function seedCallsWithChat(owner: User, claimer: User, joiner: User, startsAt: number) {
	const call = { note: NOTE, startsAt, claimedBy: claimer.id };
	// Who reads what goes by these times: each one its own, and all after the claims below.
	const at = Date.now();
	const claimedWithChat = seedSlot(owner, call);
	seedMessage(claimedWithChat, owner, { body: SAID_BY_OWNER, at: at + 1000 });
	seedMessage(claimedWithChat, claimer, { body: SAID_BY_CLAIMER, at: at + 2000 });
	const joinedWithChat = seedSlot(owner, { ...call, openedAt: at });
	seedMessage(joinedWithChat, owner, { body: SAID_BY_OWNER, at: at + 1000 });
	expect(joinSlot(seedDb(), joinedWithChat.id, joiner.id, at + 2000).ok).toBe(true);
	seedMessage(joinedWithChat, claimer, { body: SAID_BY_CLAIMER, at: at + 3000 });
	seedMessage(joinedWithChat, joiner, { body: SAID_BY_JOINER, at: at + 4000 });
	return { claimedWithChat, joinedWithChat };
}

/** Every message in the chat of `slot`, as its `owner` reads it. */
function saidIn(slot: Slot, owner: User): string[] {
	const chat = listMessages(seedDb(), slot.id, owner.id, Date.now());
	return (chat?.items ?? []).flatMap((item) => (item.kind === 'message' ? [item.body] : []));
}

test('to a friend of the owner who is not a friend of whoever claimed, a call looks the same whether it was opened, joined, filled or written in', async ({
	browser,
	baseURL
}) => {
	// Several hundred requests: every state at every address, for three people.
	test.slow();
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100' });
	const bob = seedUser({ displayName: BOB, phone: '+15550101' });
	befriend(ana, bob);
	// Six calls at the same time with the same note, so that only what became of each differs.
	const startsAt = tomorrowAt(15);
	const calls = seedGroupCalls(ana, bob, startsAt);
	const call = { note: NOTE, startsAt, claimedBy: bob.id };
	// Opened and closed again with nobody having joined.
	const closedAgain = seedSlot(ana, { ...call, openedAt: Date.now() });
	expect(closeToMutuals(seedDb(), closedAgain.id, ana.id, Date.now()).ok).toBe(true);
	// Given back by Bob with two friends on it: the one who joined first has it now.
	const [later, first] = calls.joiners;
	const promoted = seedSlot(ana, { ...call, joiners: [first.id, later.id] });
	expect(releaseSlot(seedDb(), promoted.id, bob.id, Date.now())).toEqual({
		ok: true,
		value: { promotedId: first.id }
	});
	// With words in their chats: between the two, and with a friend of both who joined.
	const chats = seedCallsWithChat(ana, bob, calls.joiners[2], startsAt);
	const states = {
		claimed: seedSlot(ana, call),
		opened: calls.opened,
		joined: calls.joined,
		full: calls.full,
		closedAgain,
		promoted,
		claimedWithChat: chats.claimedWithChat,
		joinedWithChat: chats.joinedWithChat
	};
	// Niko is Ana's friend and knows nobody else here. Teo is Ana's friend and a friend of one
	// who joined (the one on the `joined` call, still a joiner on the `promoted` one), but not of
	// Bob nor of whoever has Bob's place: a call is opened to the friends of BOTH its people.
	const niko = seedUser({ displayName: 'Niko' });
	const teo = seedUser({ displayName: 'Teo' });
	befriend(ana, niko);
	befriend(ana, teo);
	befriend(teo, later);
	// Mira is a friend of both Ana and Bob and on none of the calls. The ones she may join look
	// different to her, as they should. A full one must not: it is the call that was never
	// opened, or was closed again, to the byte. And so is one with a chat she is not part of.
	const mira = seedUser({ displayName: 'Mira' });
	befriend(ana, mira);
	befriend(bob, mira);
	type State = keyof typeof states;
	const everyState = Object.keys(states) as State[];
	const viewers: { viewer: User; compared: State[]; mayJoinSome: boolean }[] = [
		{ viewer: niko, compared: everyState, mayJoinSome: false },
		{ viewer: teo, compared: everyState, mayJoinSome: false },
		{
			viewer: mira,
			compared: ['claimed', 'closedAgain', 'full', 'claimedWithChat'],
			mayJoinSome: true
		}
	];
	const never = [
		BOB,
		...JOINERS,
		...['15550100', '15550101', '15550102', '15550103', '15550104', '15550105'],
		...['claimerName', 'claimerContact', 'moreCount', 'pushReady', 'sharedBy'],
		'catching up',
		'mutual friends',
		...OF_A_CHAT
	];
	const rows = () =>
		Object.values(states).map((slot) => ({
			slot: stored(slot),
			joiners: joinersOf(seedDb(), slot.id),
			said: saidIn(slot, ana)
		}));
	const before = rows();
	const posts: [string, Record<string, string>][] = [
		['open', {}],
		['open', { expected: BOB }],
		['close', {}],
		['join', {}],
		['leave', {}],
		['say', { body: SAID_FROM_OFF }]
	];

	for (const { viewer, compared, mayJoinSome } of viewers) {
		const context = await browser.newContext({ timezoneId: 'UTC' });
		await signIn(context, viewer);

		// The page and the data behind it, for the plain address and for every flag the group
		// actions (and the older ones) leave in it: one answer per address for all the states
		// compared, to the byte.
		for (const [query, heading] of [
			['', 'Taken'],
			['?full=1', 'This one filled up a moment ago'],
			['?left=1', 'Taken'],
			['?kept=1', 'Taken'],
			['?changed=1', 'Taken'],
			['?released=1', 'Taken'],
			['?cancelled=1', 'Taken'],
			['?claimed=1', 'Taken'],
			['?posted=1', 'Taken'],
			['?lost=1', 'Someone got there a moment before you']
		]) {
			const seen = { html: new Set<string>(), data: new Set<string>() };
			for (const state of compared) {
				const { id } = states[state];
				const where = `${viewer.displayName} ${state} ${query}`;
				const page = await context.request.get(`/slots/${id}${query}`);
				expect(page.status(), where).toBe(200);
				const data = await context.request.get(`/slots/${id}/__data.json${query}`);
				expect(data.status(), where).toBe(200);
				const html = (await page.text()).replaceAll(id, 'SLOT');
				const json = (await data.text()).replaceAll(id, 'SLOT');
				expect(html, where).toContain(`>${heading}</h1>`);
				// Whose it is and when: what any friend of Ana's sees of a slot someone holds.
				expect(html, where).toContain(NOTE);
				for (const absent of never) {
					expect(html, `${where} ${absent}`).not.toContain(absent);
					expect(json, `${where} ${absent}`).not.toContain(absent);
				}
				seen.html.add(html);
				seen.data.add(json);
			}
			expect(seen.html.size, `${viewer.displayName} ${query}`).toBe(1);
			expect(seen.data.size, `${viewer.displayName} ${query}`).toBe(1);
		}
		if (mayJoinSome) {
			await context.close();
			continue;
		}

		// Trying each group action tells them nothing either: one answer for every state.
		for (const [action, form] of posts) {
			for (const [state, { id }] of Object.entries(states)) {
				expect(
					await postAction(context.request, `/slots/${id}?/${action}`, baseURL!, form),
					`${viewer.displayName} ${state} ${action}`
				).toBe(`/slots/${id}`);
			}
		}

		// The feed lists them all and the week draws them (all at one time: one block and
		// "+N more"), and neither names anybody on any of them.
		for (const path of ['/', '/__data.json', '/week', '/week/__data.json']) {
			const listed = await (await context.request.get(path)).text();
			if (!path.startsWith('/week')) {
				for (const { id } of Object.values(states)) expect(listed, path).toContain(id);
			}
			for (const absent of never.filter((text) => text !== 'sharedBy')) {
				expect(listed, `${viewer.displayName} ${path} ${absent}`).not.toContain(absent);
			}
		}
		await context.close();
	}

	// All of that changed nothing: nobody joined, left, opened or closed anything, or wrote a word.
	expect(rows()).toEqual(before);

	// And what was looked for is what a chat does put in a page: its owner's has every bit of it.
	const anas = await browser.newContext({ timezoneId: 'UTC' });
	await signIn(anas, ana);
	const { id } = chats.joinedWithChat;
	const html = await (await anas.request.get(`/slots/${id}`)).text();
	const data = await (await anas.request.get(`/slots/${id}/__data.json`)).text();
	const written = [SAID_BY_OWNER, SAID_BY_CLAIMER, SAID_BY_JOINER, 'authorName', 'joinedName'];
	for (const present of written) {
		expect(html, present).toContain(present);
		expect(data, present).toContain(present);
	}
	expect(html).toContain('chat:{');
	expect(data).toContain('"chat"');
	await anas.close();
});

/**
 * The name every viewer of the audience test goes by, so that their pages can be compared to the
 * byte (the layout greets people by name); long, for the reason given at `ANA`.
 */
const LOOKER = 'Mira Looks-At-Slots';
const RESTRICTED_NOTE = 'only-for-some-of-my-friends-this-one';

test('to a friend a slot’s audience leaves out, it is exactly what it is to a stranger, in every state, at every address, for every action; a friend made later sees "all except" and not "only"', async ({
	browser,
	baseURL
}) => {
	// About a thousand requests: every state of two audiences at every address, for four people.
	test.slow();
	const ana = seedUser({ displayName: ANA, phone: '+15550100' });
	const bob = seedUser({ displayName: BOB, phone: '+15550101' });
	const sam = seedUser({ displayName: JOINERS[0], phone: '+15550102' });
	// Mira and Teo are friends of both Ana and Bob, left out of every slot here: `only` does not
	// name them and `except` does. The stranger is nobody's friend but Bob's.
	const leftOut = [seedUser({ displayName: LOOKER }), seedUser({ displayName: LOOKER })];
	const stranger = seedUser({ displayName: LOOKER });
	for (const friend of [bob, sam, ...leftOut]) befriend(ana, friend);
	for (const friend of [sam, ...leftOut, stranger]) befriend(bob, friend);

	const seedAll = (audience: { mode: 'only' | 'except'; userIds: string[] }) => {
		const call = { note: RESTRICTED_NOTE, claimedBy: bob.id, audience };
		const withChat = seedSlot(ana, { ...call, startsAt: tomorrowAt(16), joiners: [sam.id] });
		seedMessage(withChat, ana, { body: SAID_BY_OWNER, at: Date.now() + 1000 });
		seedMessage(withChat, sam, { body: SAID_BY_JOINER, at: Date.now() + 2000 });
		return {
			open: seedSlot(ana, { note: RESTRICTED_NOTE, startsAt: tomorrowAt(9), audience }).id,
			released: seedSlot(ana, {
				note: RESTRICTED_NOTE,
				startsAt: tomorrowAt(10),
				releasedBy: bob.id,
				audience
			}).id,
			claimed: seedSlot(ana, { ...call, startsAt: tomorrowAt(11) }).id,
			cancelled: seedSlot(ana, { ...call, startsAt: tomorrowAt(12), status: 'cancelled' }).id,
			opened: seedSlot(ana, { ...call, startsAt: tomorrowAt(13), openedAt: Date.now() }).id,
			joined: seedSlot(ana, { ...call, startsAt: tomorrowAt(14), joiners: [sam.id] }).id,
			withChat: withChat.id
		};
	};
	const only = seedAll({ mode: 'only', userIds: [bob.id, sam.id] });
	const except = seedAll({ mode: 'except', userIds: leftOut.map((person) => person.id) });
	// Lia becomes Ana's friend (and Bob's) after all of it was posted.
	const lia = seedUser({ displayName: LOOKER });
	befriend(ana, lia);
	befriend(bob, lia);

	const restricted = [...Object.values(only), ...Object.values(except)];
	const never = [
		RESTRICTED_NOTE,
		ANA,
		BOB,
		JOINERS[0],
		'15550100',
		'15550101',
		'15550102',
		'og:',
		'sharedBy',
		'audience',
		'Only ',
		...OF_A_CHAT
	];
	const rows = () =>
		restricted.map((id) => ({
			slot: seedDb().select().from(slots).where(eq(slots.id, id)).get(),
			joiners: joinersOf(seedDb(), id),
			said: listMessages(seedDb(), id, ana.id, Date.now())?.items.length ?? null
		}));
	const before = rows();
	const queries = [
		'',
		'?via=',
		'?via=not-a-token',
		'?full=1',
		'?lost=1',
		'?left=1',
		'?cancelled=1',
		'?posted=1'
	];
	const posts: [string, Record<string, string>][] = [
		['claim', {}],
		['release', {}],
		['cancel', { expected: 'open' }],
		['open', {}],
		['close', {}],
		['join', {}],
		['leave', {}],
		['say', { body: SAID_FROM_OFF }]
	];

	/** Everything one viewer is answered about `ids`, with what is their own written out. */
	const answersFor = async (viewer: User, ids: string[]) => {
		const context = await browser.newContext({ timezoneId: 'UTC' });
		await signIn(context, viewer);
		const own = (text: string) =>
			[viewer.inviteToken, viewer.id, viewer.username ?? 'no username'].reduce(
				(written, mine) => written.replaceAll(mine, 'OWN'),
				text
			);
		const answers: string[] = [];
		for (const id of ids) {
			for (const query of [...queries, `?via=${viewer.inviteToken}`]) {
				const where = `${viewer.id} ${id} ${query}`;
				const page = await context.request.get(`/slots/${id}${query}`);
				const data = await context.request.get(`/slots/${id}/__data.json${query}`);
				expect(page.status(), where).toBe(200);
				expect(data.status(), where).toBe(200);
				const html = own((await page.text()).replaceAll(id, 'SLOT'));
				const json = own((await data.text()).replaceAll(id, 'SLOT'));
				for (const absent of never) {
					expect(html, `${where} ${absent}`).not.toContain(absent);
					expect(json, `${where} ${absent}`).not.toContain(absent);
				}
				answers.push(html, json);
			}
			// Every action is answered with the page, as on a slot that was never there.
			for (const [action, form] of posts) {
				const location = await postAction(
					context.request,
					`/slots/${id}?/${action}`,
					baseURL!,
					form
				);
				expect(location, `${viewer.id} ${id} ${action}`).toBe(`/slots/${id}`);
				answers.push(`${action} answered`);
			}
		}
		return { context, answers };
	};

	// The stranger's answers: one for every slot, as for a slot that was never there.
	const strangers = await answersFor(stranger, [...restricted, newId()]);
	const perSlot = strangers.answers.length / (restricted.length + 1);
	const neverThere = strangers.answers.slice(-perSlot);
	for (let at = 0; at < restricted.length; at++) {
		expect(strangers.answers.slice(at * perSlot, (at + 1) * perSlot), `slot ${at}`).toEqual(
			neverThere
		);
	}
	await strangers.context.close();

	for (const viewer of leftOut) {
		const { context, answers } = await answersFor(viewer, restricted);
		for (let at = 0; at < restricted.length; at++) {
			expect(answers.slice(at * perSlot, (at + 1) * perSlot), `left out, slot ${at}`).toEqual(
				neverThere
			);
		}
		// Ana's own link offers a friend nothing: the page as without it, "gone" (unlike a
		// stranger, who is offered to connect: that is about the link, not the slot).
		for (const id of restricted) {
			const page = await context.request.get(`/slots/${id}?via=${ana.inviteToken}`);
			const html = (await page.text()).replaceAll(id, 'SLOT');
			expect(html).toContain(GONE);
			expect(html).not.toContain(RESTRICTED_NOTE);
		}
		// The feed and the week have none of them, and the left-out two get the same of both.
		for (const path of ['/', '/__data.json', '/week', '/week/__data.json']) {
			const listed = await (await context.request.get(path)).text();
			for (const id of restricted) expect(listed, `${path} ${id}`).not.toContain(id);
			for (const absent of never) expect(listed, `${path} ${absent}`).not.toContain(absent);
		}
		await context.close();
	}

	// The friend made later: "all except" is theirs to see, "only" is a slot that was never there.
	const later = await answersFor(lia, Object.values(only));
	for (let at = 0; at < Object.values(only).length; at++) {
		expect(later.answers.slice(at * perSlot, (at + 1) * perSlot), `only, slot ${at}`).toEqual(
			neverThere
		);
	}
	const liaPage = await later.context.request.get(`/slots/${except.open}`);
	expect(await liaPage.text()).toContain(`>${ANA} is free`);
	await later.context.close();

	// Nobody claimed, joined, opened, closed, cancelled, gave back or wrote anything.
	expect(rows()).toEqual(before);

	// And the people they are for do see them: Bob his feed, Ana her line.
	const bobs = await browser.newContext({ timezoneId: 'UTC' });
	await signIn(bobs, bob);
	const bobsFeed = await (await bobs.request.get('/__data.json')).text();
	for (const id of [only.open, except.open]) expect(bobsFeed).toContain(id);
	await bobs.close();
	// The owner's line is the owner's: the people on the call, whom it was for, get no trace of it.
	for (const [person, ids] of [
		[bob, [only.claimed, except.claimed, only.joined, except.joined]],
		[sam, [only.joined, except.joined, only.withChat, except.withChat]]
	] as const) {
		const theirs = await browser.newContext({ timezoneId: 'UTC' });
		await signIn(theirs, person);
		for (const id of ids) {
			const html = await (await theirs.request.get(`/slots/${id}`)).text();
			const json = await (await theirs.request.get(`/slots/${id}/__data.json`)).text();
			expect(html, `${person.displayName} ${id}`).toContain(RESTRICTED_NOTE);
			// The key, and the line in each wording it has ("Not now" elsewhere on a page is fine).
			const lines = [`Only ${BOB}`, `Only ${JOINERS[0]}`, 'Only you', `Not ${LOOKER}`];
			for (const absent of ['audience', ...lines]) {
				expect(html, `${person.displayName} ${id} ${absent}`).not.toContain(absent);
				expect(json, `${person.displayName} ${id} ${absent}`).not.toContain(absent);
			}
		}
		await theirs.close();
	}
	const anas = await browser.newContext({ timezoneId: 'UTC' });
	await signIn(anas, ana);
	const anasOnly = await (await anas.request.get(`/slots/${only.open}`)).text();
	expect(anasOnly).toContain(`Only ${BOB}, ${JOINERS[0]}`);
	const anasExcept = await (await anas.request.get(`/slots/${except.claimed}`)).text();
	expect(anasExcept).toContain(`Not ${LOOKER}, ${LOOKER}`);
	await anas.close();
});
