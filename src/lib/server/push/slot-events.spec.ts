import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { pushSubscriptions, sessions, slots, type User } from '#lib/server/db/schema.ts';
import { addFriendship, removeFriendship } from '#lib/server/friends/index.ts';
import { fakeSender, insertSubscription, refusal, type Sent } from '#lib/server/push/fixtures.ts';
import type { Sender } from '#lib/server/push/send.ts';
import {
	announceCancelled,
	announceClaimed,
	announceJoined,
	announceLeft,
	announceOpened,
	announcePosted,
	announceReleased,
	OPENED_BY_OWNER_PUSH_LIMIT,
	OPENED_BY_OWNER_PUSH_WINDOW_MS,
	OPENED_PAIR_PUSH_LIMIT,
	POSTED_PUSH_LIMIT,
	POSTED_PUSH_WINDOW_MS,
	SEAT_PUSH_LIMIT,
	SLOT_PUSH_WINDOW_MS,
	topicFor
} from '#lib/server/push/slot-events.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import {
	cancelSlot,
	claimSlot,
	closeToMutuals,
	getSlotForViewer,
	joinSlot,
	leaveSlot,
	openToMutuals,
	releaseSlot,
	SLOT_MAX_AHEAD_MS,
	SLOT_MAX_MS
} from '#lib/server/slots/index.ts';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** Friday 27 November 2026, 12:00 UTC. */
const NOW = Date.UTC(2026, 10, 27, 12, 0);
const AT_FOUR = { startsAt: Date.UTC(2026, 10, 27, 16, 0), endsAt: Date.UTC(2026, 10, 27, 17, 0) };

let db: Db;
let ana: User;
let bob: User;
let mira: User;
/** Knows nobody. */
let niko: User;

beforeEach(() => {
	resetRateLimits();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	db = createTestDb();
	ana = insertUser(db, { displayName: 'Ana', tz: 'Europe/Sofia' });
	bob = insertUser(db, { displayName: 'Bob', tz: 'Europe/London' });
	mira = insertUser(db, { displayName: 'Mira', tz: 'Asia/Tokyo' });
	niko = insertUser(db, { displayName: 'Niko', tz: 'Europe/London' });
	addFriendship(db, ana.id, bob.id, NOW);
	addFriendship(db, ana.id, mira.id, NOW);
});
afterEach(() => vi.restoreAllMocks());

describe('announcePosted', () => {
	it("tells the owner's friends, each in their own zone, and nobody else", async () => {
		const bobsPhone = insertSubscription(db, bob, {}, NOW);
		const bobsLaptop = insertSubscription(db, bob, {}, NOW);
		const miras = insertSubscription(db, mira, {}, NOW);
		insertSubscription(db, ana, {}, NOW);
		insertSubscription(db, niko, {}, NOW);
		const slot = insertSlot(db, ana.id, { ...AT_FOUR, note: 'Walking the dog' }, NOW);
		const { sender, sent } = fakeSender();

		await announcePosted(db, sender, slot.id, NOW);

		const titles = new Map(sent.map(({ endpoint, payload }) => [endpoint, payload.title]));
		expect(titles).toEqual(
			new Map([
				[bobsPhone.endpoint, 'Ana is free 16:00–17:00'],
				[bobsLaptop.endpoint, 'Ana is free 16:00–17:00'],
				[miras.endpoint, 'Ana is free tomorrow 01:00–02:00']
			])
		);
		expect(sent[0].payload).toMatchObject({
			body: 'Walking the dog',
			tag: `slot-${slot.id}`,
			url: `/slots/${slot.id}`
		});
		// Kept by the push service until the slot ends, replacing older news about the same slot.
		expect(sent[0].options).toEqual({ ttlSeconds: 5 * 60 * 60, topic: topicFor(slot.id) });
	});

	it('gives the push service a topic that is the same for one slot and is not its id', async () => {
		insertSubscription(db, bob, {}, NOW);
		insertSubscription(db, ana, {}, NOW);
		const slot = insertSlot(db, ana.id, AT_FOUR, NOW);
		const other = insertSlot(db, ana.id, { ...AT_FOUR, claimedBy: bob.id }, NOW);
		const { sender, sent } = fakeSender();

		await announcePosted(db, sender, slot.id, NOW);
		await announceClaimed(db, sender, other.id, NOW);

		const [posted, claimed] = sent.map((one) => one.options.topic);
		expect(posted).toBe(topicFor(slot.id));
		expect(posted).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(posted).not.toContain(slot.id);
		expect(claimed).toBe(topicFor(other.id));
		expect(claimed).not.toBe(posted);
	});

	it('marks the time as UTC for a friend whose zone is not known', async () => {
		const teo = insertUser(db, { displayName: 'Teo' });
		addFriendship(db, ana.id, teo.id, NOW);
		insertSubscription(db, teo, {}, NOW);
		const slot = insertSlot(db, ana.id, AT_FOUR, NOW);
		const { sender, sent } = fakeSender();

		await announcePosted(db, sender, slot.id, NOW);

		expect(sent.map((one) => one.payload.title)).toEqual(['Ana is free 16:00–17:00 UTC']);
	});

	it('respects "A friend is free": a browser with it off is skipped, whatever "Activity" says', async () => {
		insertSubscription(db, bob, { notifyNewSlots: false, notifyActivity: true }, NOW);
		const wanted = insertSubscription(
			db,
			bob,
			{ notifyNewSlots: true, notifyActivity: false },
			NOW
		);
		const slot = insertSlot(db, ana.id, AT_FOUR, NOW);
		const { sender, sent } = fakeSender();

		await announcePosted(db, sender, slot.id, NOW);

		expect(sent.map((one) => one.endpoint)).toEqual([wanted.endpoint]);
	});

	it('skips a browser whose session was revoked', async () => {
		const row = insertSubscription(db, bob, {}, NOW);
		// As if the row had outlived its session: signing out normally deletes it.
		db.update(sessions).set({ revokedAt: NOW }).where(eq(sessions.id, row.sessionId)).run();
		const slot = insertSlot(db, ana.id, AT_FOUR, NOW);
		const { sender, sent } = fakeSender();

		await announcePosted(db, sender, slot.id, NOW);

		expect(sent).toEqual([]);
	});

	it('tells nobody about a slot friends cannot claim: missing, ended, cancelled or taken', async () => {
		insertSubscription(db, bob, {}, NOW);
		insertSubscription(db, mira, {}, NOW);
		const ended = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - 2 * HOUR_MS, endsAt: NOW - HOUR_MS },
			NOW
		);
		const cancelled = insertSlot(db, ana.id, { ...AT_FOUR, status: 'cancelled' }, NOW);
		const taken = insertSlot(db, ana.id, { ...AT_FOUR, claimedBy: bob.id }, NOW);
		const { sender, sent } = fakeSender();

		for (const slotId of ['no-such-slot', ended.id, cancelled.id, taken.id]) {
			await announcePosted(db, sender, slotId, NOW);
		}

		expect(sent).toEqual([]);
	});

	it('tells nobody who stopped being a friend before it was sent', async () => {
		insertSubscription(db, bob, {}, NOW);
		const miras = insertSubscription(db, mira, {}, NOW);
		const slot = insertSlot(db, ana.id, AT_FOUR, NOW);
		removeFriendship(db, ana.id, bob.id, NOW);
		const { sender, sent } = fakeSender();

		await announcePosted(db, sender, slot.id, NOW);

		expect(sent.map((one) => one.endpoint)).toEqual([miras.endpoint]);
	});

	describe('the cap per poster and friend', () => {
		/** Posts `count` slots for `owner`, an hour apart, and announces each at `at`. */
		async function post(owner: User, count: number, at: number, sender = fakeSender()) {
			for (let i = 0; i < count; i++) {
				const startsAt = at + (i + 1) * HOUR_MS;
				const slot = insertSlot(db, owner.id, { startsAt, endsAt: startsAt + 30 * MINUTE_MS }, at);
				await announcePosted(db, sender.sender, slot.id, at);
			}
			return sender.sent.length;
		}

		it('is 2 posts in 6 hours', () => {
			expect([POSTED_PUSH_LIMIT, POSTED_PUSH_WINDOW_MS]).toEqual([2, 6 * HOUR_MS]);
		});

		it('pushes the first posts and not the ones over the cap, until the window is over', async () => {
			insertSubscription(db, bob, {}, NOW);

			expect(await post(ana, 5, NOW)).toBe(POSTED_PUSH_LIMIT);
			expect(await post(ana, 1, NOW + POSTED_PUSH_WINDOW_MS - 1)).toBe(0);
			expect(await post(ana, 1, NOW + POSTED_PUSH_WINDOW_MS)).toBe(1);
		});

		it('counts a slot that was cancelled and posted again: it is a new slot', async () => {
			insertSubscription(db, bob, {}, NOW);
			const { sender, sent } = fakeSender();
			for (let i = 0; i < 3; i++) {
				const slot = insertSlot(db, ana.id, AT_FOUR, NOW);
				await announcePosted(db, sender, slot.id, NOW);
				// Cancelled: gone from every friend's view, and the same hour can be posted again.
				db.update(slots).set({ status: 'cancelled' }).where(eq(slots.id, slot.id)).run();
			}

			expect(sent.map((one) => one.payload.tag)).toHaveLength(POSTED_PUSH_LIMIT);
			expect(new Set(sent.map((one) => one.payload.tag)).size).toBe(POSTED_PUSH_LIMIT);
		});

		it('is each poster’s own', async () => {
			addFriendship(db, bob.id, mira.id, NOW);
			insertSubscription(db, mira, {}, NOW);

			expect(await post(ana, 3, NOW)).toBe(POSTED_PUSH_LIMIT);
			expect(await post(bob, 3, NOW)).toBe(POSTED_PUSH_LIMIT);
		});

		it('is counted for each friend: one who was rung twice does not stop another being rung', async () => {
			const bobs = insertSubscription(db, bob, {}, NOW);
			const { sender, sent } = fakeSender();
			expect(await post(ana, 2, NOW, { sender, sent })).toBe(2);
			const miras = insertSubscription(db, mira, {}, NOW);

			await post(ana, 2, NOW, { sender, sent });

			// Bob's two are spent; Mira, who had no browser then, is rung about both new ones.
			expect(sent.filter((one) => one.endpoint === bobs.endpoint)).toHaveLength(2);
			expect(sent.filter((one) => one.endpoint === miras.endpoint)).toHaveLength(2);
		});

		it('is not spent on a post that would ring nobody', async () => {
			// Nobody has notifications on yet, or only with "A friend is free" off.
			insertSubscription(db, mira, { notifyNewSlots: false }, NOW);
			expect(await post(ana, 4, NOW)).toBe(0);

			insertSubscription(db, bob, {}, NOW);

			expect(await post(ana, 4, NOW)).toBe(POSTED_PUSH_LIMIT);
		});
	});
});

describe('announceClaimed', () => {
	it('tells the owner who will call, and neither the claimer nor anyone else', async () => {
		const anas = insertSubscription(db, ana, {}, NOW);
		insertSubscription(db, bob, {}, NOW);
		insertSubscription(db, mira, {}, NOW);
		const slot = insertSlot(db, ana.id, { ...AT_FOUR, claimedBy: bob.id }, NOW);
		const { sender, sent } = fakeSender();

		await announceClaimed(db, sender, slot.id, NOW);

		expect(sent).toEqual([
			{
				endpoint: anas.endpoint,
				payload: {
					title: 'Bob will call you 18:00–19:00',
					body: 'Tap to open it.',
					tag: `slot-${slot.id}`,
					url: `/slots/${slot.id}`
				},
				options: { ttlSeconds: 5 * 60 * 60, topic: topicFor(slot.id) }
			}
		]);
	});

	it('respects "Activity": a browser with it off is skipped, whatever "A friend is free" says', async () => {
		insertSubscription(db, ana, { notifyActivity: false, notifyNewSlots: true }, NOW);
		const wanted = insertSubscription(
			db,
			ana,
			{ notifyActivity: true, notifyNewSlots: false },
			NOW
		);
		const slot = insertSlot(db, ana.id, { ...AT_FOUR, claimedBy: bob.id }, NOW);
		const { sender, sent } = fakeSender();

		await announceClaimed(db, sender, slot.id, NOW);

		expect(sent.map((one) => one.endpoint)).toEqual([wanted.endpoint]);
	});

	it('says nothing when the slot is not claimed by a friend any more, or has ended', async () => {
		insertSubscription(db, ana, {}, NOW);
		const open = insertSlot(db, ana.id, AT_FOUR, NOW);
		const byAStranger = insertSlot(db, ana.id, { ...AT_FOUR, claimedBy: niko.id }, NOW);
		const ended = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - 2 * HOUR_MS, endsAt: NOW - HOUR_MS, claimedBy: bob.id },
			NOW
		);
		const { sender, sent } = fakeSender();

		for (const slotId of ['no-such-slot', open.id, byAStranger.id, ended.id]) {
			await announceClaimed(db, sender, slotId, NOW);
		}

		expect(sent).toEqual([]);
	});
});

describe('announceReleased', () => {
	it('tells the owner who cannot make it, and not the friend who gave it back', async () => {
		const anas = insertSubscription(db, ana, {}, NOW);
		insertSubscription(db, bob, {}, NOW);
		insertSubscription(db, mira, {}, NOW);
		const slot = insertSlot(db, ana.id, { ...AT_FOUR, releasedBy: bob.id }, NOW);
		const { sender, sent } = fakeSender();

		await announceReleased(db, sender, slot.id, bob.id, NOW);

		expect(sent.map(({ endpoint, payload }) => ({ endpoint, ...payload }))).toEqual([
			{
				endpoint: anas.endpoint,
				title: "Bob can't make it",
				body: 'Your slot 18:00–19:00 is open again.',
				tag: `slot-${slot.id}`,
				url: `/slots/${slot.id}`
			}
		]);
	});

	it('respects "Activity"', async () => {
		insertSubscription(db, ana, { notifyActivity: false }, NOW);
		const slot = insertSlot(db, ana.id, { ...AT_FOUR, releasedBy: bob.id }, NOW);
		const { sender, sent } = fakeSender();

		await announceReleased(db, sender, slot.id, bob.id, NOW);

		expect(sent).toEqual([]);
	});

	it('says nothing when the slot has moved on, or the releaser is someone else', async () => {
		insertSubscription(db, ana, {}, NOW);
		const reclaimed = insertSlot(
			db,
			ana.id,
			{ ...AT_FOUR, releasedBy: bob.id, claimedBy: mira.id },
			NOW
		);
		const released = insertSlot(db, ana.id, { ...AT_FOUR, releasedBy: bob.id }, NOW);
		const byAStranger = insertSlot(db, ana.id, { ...AT_FOUR, releasedBy: niko.id }, NOW);
		const { sender, sent } = fakeSender();

		await announceReleased(db, sender, reclaimed.id, bob.id, NOW);
		await announceReleased(db, sender, released.id, mira.id, NOW);
		// No longer a friend: the owner's page would not name them either.
		await announceReleased(db, sender, byAStranger.id, niko.id, NOW);
		await announceReleased(db, sender, 'no-such-slot', bob.id, NOW);

		expect(sent).toEqual([]);
	});
});

describe('announceCancelled', () => {
	it('tells the friend who had claimed it, in their zone, and nobody else', async () => {
		insertSubscription(db, ana, {}, NOW);
		insertSubscription(db, bob, {}, NOW);
		const miras = insertSubscription(db, mira, {}, NOW);
		const slot = insertSlot(
			db,
			ana.id,
			{ ...AT_FOUR, claimedBy: mira.id, status: 'cancelled' },
			NOW
		);
		const { sender, sent } = fakeSender();

		await announceCancelled(db, sender, slot.id, mira.id, [], NOW);

		expect(sent.map(({ endpoint, payload }) => ({ endpoint, ...payload }))).toEqual([
			{
				endpoint: miras.endpoint,
				title: 'Ana had to cancel tomorrow 01:00–02:00',
				body: 'That call is off.',
				tag: `slot-${slot.id}`,
				url: `/slots/${slot.id}`
			}
		]);
	});

	it('respects "Activity", and says nothing when nobody had claimed the slot', async () => {
		insertSubscription(db, bob, { notifyActivity: false }, NOW);
		insertSubscription(db, mira, {}, NOW);
		const claimed = insertSlot(
			db,
			ana.id,
			{ ...AT_FOUR, claimedBy: bob.id, status: 'cancelled' },
			NOW
		);
		const unclaimed = insertSlot(db, ana.id, { ...AT_FOUR, status: 'cancelled' }, NOW);
		const { sender, sent } = fakeSender();

		await announceCancelled(db, sender, claimed.id, bob.id, [], NOW);
		await announceCancelled(db, sender, unclaimed.id, null, [], NOW);
		// Someone who was not on its call may not learn that it was cancelled.
		await announceCancelled(db, sender, claimed.id, mira.id, [mira.id, niko.id], NOW);
		await announceCancelled(db, sender, 'no-such-slot', bob.id, [mira.id], NOW);

		expect(sent).toEqual([]);
	});
});

describe('a call opened to mutual friends', () => {
	/** Like Mira a friend of both Ana and Bob, and no friend of Mira's. No stored zone. */
	let teo: User;
	/** Whose browser each subscription is. */
	const phones = new Map<string, string>();

	const at = (minutes: number) => NOW + minutes * MINUTE_MS;

	function subscribe(...people: User[]): void {
		for (const person of people) {
			phones.set(insertSubscription(db, person, {}, NOW).endpoint, person.displayName);
		}
	}

	/** Who was sent what, as "title | body" by name. Nobody may be sent two. */
	function told(sent: Sent[]): Record<string, string> {
		const byName: Record<string, string> = {};
		for (const { endpoint, payload } of sent) {
			const name = phones.get(endpoint)!;
			expect(byName[name], `a second message to ${name}`).toBeUndefined();
			byName[name] = `${payload.title} | ${payload.body}`;
		}
		return byName;
	}

	function friendOfBoth(person: User): void {
		addFriendship(db, ana.id, person.id, NOW);
		addFriendship(db, bob.id, person.id, NOW);
	}

	/** Ana's slot at four, claimed by Bob. */
	function call(input: Parameters<typeof insertSlot>[2] = {}) {
		return insertSlot(db, ana.id, { ...AT_FOUR, claimedBy: bob.id, ...input }, NOW);
	}

	function done(result: { ok: boolean }): void {
		expect(result).toMatchObject({ ok: true });
	}

	beforeEach(() => {
		phones.clear();
		teo = insertUser(db, { displayName: 'Teo' });
		friendOfBoth(mira);
		friendOfBoth(teo);
	});

	describe('announceOpened', () => {
		it('tells the other of the two who opened it, and the friends of both that they may join', async () => {
			// A friend of Ana's who does not know Bob.
			addFriendship(db, ana.id, niko.id, NOW);
			subscribe(ana, bob, mira, teo, niko);
			const slot = call();
			expect(openToMutuals(db, slot.id, bob.id, NOW)).toEqual({
				ok: true,
				value: { firstTime: true }
			});
			const { sender, sent } = fakeSender();

			await announceOpened(db, sender, slot.id, bob.id, NOW);

			expect(told(sent)).toEqual({
				Ana: 'Bob opened your catch-up 18:00–19:00 | Mutual friends can join.',
				Mira: 'Ana and Bob are catching up tomorrow 01:00–02:00 | Tap to join them.',
				Teo: 'Ana and Bob are catching up 16:00–17:00 UTC | Tap to join them.'
			});
			for (const one of sent) {
				expect(one.payload).toMatchObject({ tag: `slot-${slot.id}`, url: `/slots/${slot.id}` });
				expect(one.options).toEqual({ ttlSeconds: 5 * 60 * 60, topic: topicFor(slot.id) });
			}
		});

		it('names the owner to the claimer when it was the owner who opened it', async () => {
			// A friend of Bob's who does not know Ana.
			addFriendship(db, bob.id, niko.id, NOW);
			subscribe(ana, bob, mira, niko);
			const slot = call();
			done(openToMutuals(db, slot.id, ana.id, NOW));
			const { sender, sent } = fakeSender();

			await announceOpened(db, sender, slot.id, ana.id, NOW);

			expect(told(sent)).toEqual({
				Bob: 'Ana opened your catch-up 16:00–17:00 | Mutual friends can join.',
				Mira: 'Ana and Bob are catching up tomorrow 01:00–02:00 | Tap to join them.'
			});
		});

		it('goes by "Activity" for the other of the two and by "A friend is free" for their friends', async () => {
			insertSubscription(db, ana, { notifyActivity: false, notifyNewSlots: true }, NOW);
			const anas = insertSubscription(
				db,
				ana,
				{ notifyActivity: true, notifyNewSlots: false },
				NOW
			);
			insertSubscription(db, mira, { notifyNewSlots: false, notifyActivity: true }, NOW);
			const miras = insertSubscription(
				db,
				mira,
				{ notifyNewSlots: true, notifyActivity: false },
				NOW
			);
			const slot = call();
			done(openToMutuals(db, slot.id, bob.id, NOW));
			const { sender, sent } = fakeSender();

			await announceOpened(db, sender, slot.id, bob.id, NOW);

			expect(new Map(sent.map((one) => [one.endpoint, one.payload.title]))).toEqual(
				new Map([
					[anas.endpoint, 'Bob opened your catch-up 18:00–19:00'],
					[miras.endpoint, 'Ana and Bob are catching up tomorrow 01:00–02:00']
				])
			);
		});

		it('names only the two to a friend of both, whoever has joined by then', async () => {
			subscribe(mira);
			// As if the news of the opening went out late: Teo, whom Mira does not know, is on it.
			const slot = call({ joiners: [teo.id] });
			const { sender, sent } = fakeSender();

			await announceOpened(db, sender, slot.id, bob.id, NOW);

			expect(told(sent)).toEqual({
				Mira: 'Ana and Bob are catching up tomorrow 01:00–02:00 | Tap to join them.'
			});
		});

		describe('how often', () => {
			/** Opens the call as Bob at `when` and announces it; closes it again first if need be. */
			async function open(slotId: string, when: number, byUser = bob) {
				done(closeToMutuals(db, slotId, byUser.id, when));
				expect(openToMutuals(db, slotId, byUser.id, when)).toEqual({
					ok: true,
					value: { firstTime: true }
				});
				const { sender, sent } = fakeSender();
				await announceOpened(db, sender, slotId, byUser.id, when);
				return told(sent);
			}

			it('lasts as long as a slot can, from the day it is posted', () => {
				expect(SLOT_PUSH_WINDOW_MS).toBe(SLOT_MAX_AHEAD_MS + SLOT_MAX_MS);
				expect(OPENED_PAIR_PUSH_LIMIT).toBe(3);
			});

			it('tells the friends of both once, however often the call is closed and opened again', async () => {
				subscribe(ana, mira);
				// As far ahead and as long as a slot can be, opened the moment it was posted ...
				const startsAt = NOW + SLOT_MAX_AHEAD_MS;
				const slot = call({ startsAt, endsAt: startsAt + SLOT_MAX_MS });

				expect(Object.keys(await open(slot.id, NOW))).toEqual(['Ana', 'Mira']);
				expect(Object.keys(await open(slot.id, at(5)))).toEqual(['Ana']);
				// ... and opened once more in its last minute.
				expect(Object.keys(await open(slot.id, slot.endsAt - MINUTE_MS))).toEqual(['Ana']);
			});

			it('tells the other of the two three times at most, for as long as the slot lasts', async () => {
				subscribe(ana, bob, mira);
				// As far ahead and as long as a slot can be.
				const startsAt = NOW + SLOT_MAX_AHEAD_MS;
				const slot = call({ startsAt, endsAt: startsAt + SLOT_MAX_MS });
				const other = call();

				const heard: string[] = [];
				for (let i = 0; i < OPENED_PAIR_PUSH_LIMIT + 2; i++) {
					heard.push(...Object.keys(await open(slot.id, at(i))));
				}

				expect(heard).toEqual(['Ana', 'Mira', 'Ana', 'Ana']);
				// Whoever of the two opens it: the count is the call's, not the opener's.
				expect(await open(slot.id, at(10), ana)).toEqual({});
				// Another call of the same two has its own counts.
				expect(Object.keys(await open(other.id, at(11)))).toEqual(['Ana', 'Mira']);
				// A week on, in the slot's last minutes, the count still stands ...
				const late = (minutes: number) => slot.endsAt - 10 * MINUTE_MS + minutes * MINUTE_MS;
				expect(await open(slot.id, late(0))).toEqual({});
				// ... and is Ana's and Bob's: with Teo in Bob's place, it is another call.
				done(releaseSlot(db, slot.id, bob.id, late(1)));
				done(claimSlot(db, slot.id, teo.id, late(2)));
				expect((await open(slot.id, late(3), teo)).Ana).toMatch(/^Teo opened your catch-up /);
			});

			it('tells the friends of a later claimer of the same slot, once too', async () => {
				// Teo and Mira know each other here: Mira is a friend of both, whoever of them has it.
				addFriendship(db, teo.id, mira.id, NOW);
				subscribe(ana, mira);
				const slot = call();
				expect(await open(slot.id, NOW)).toMatchObject({
					Mira: 'Ana and Bob are catching up tomorrow 01:00–02:00 | Tap to join them.'
				});

				done(releaseSlot(db, slot.id, bob.id, at(1)));
				done(claimSlot(db, slot.id, teo.id, at(2)));

				expect(await open(slot.id, at(3), teo)).toEqual({
					Ana: 'Teo opened your catch-up 18:00–19:00 | Mutual friends can join.',
					Mira: 'Ana and Teo are catching up tomorrow 01:00–02:00 | Tap to join them.'
				});
				expect(Object.keys(await open(slot.id, at(4), teo))).toEqual(['Ana']);
			});

			it('rings the friends of both for three of an owner’s calls in six hours, whoever claimed them', async () => {
				expect([OPENED_BY_OWNER_PUSH_LIMIT, OPENED_BY_OWNER_PUSH_WINDOW_MS]).toEqual([
					3,
					6 * HOUR_MS
				]);
				// Mira is a friend of both, whichever of Bob and Teo has the call.
				addFriendship(db, teo.id, mira.id, NOW);
				subscribe(mira);
				// Tomorrow's, so that they are all still on when the six hours are over.
				const tomorrow = { startsAt: NOW + 24 * HOUR_MS, endsAt: NOW + 25 * HOUR_MS };
				const first = call(tomorrow);
				const second = call({ ...tomorrow, claimedBy: teo.id });
				const third = call(tomorrow);
				const fourth = call(tomorrow);
				const fifth = call(tomorrow);

				expect(Object.keys(await open(first.id, NOW))).toEqual(['Mira']);
				expect(Object.keys(await open(second.id, at(1), teo))).toEqual(['Mira']);
				expect(Object.keys(await open(third.id, at(2)))).toEqual(['Mira']);
				expect(await open(fourth.id, at(3))).toEqual({});
				expect(await open(fourth.id, NOW + OPENED_BY_OWNER_PUSH_WINDOW_MS - 1)).toEqual({});

				// Somebody else's calls are counted apart: here Bob's, which Ana claimed.
				const bobs = insertSlot(db, bob.id, { ...tomorrow, claimedBy: ana.id }, NOW);
				expect(await open(bobs.id, at(4), ana)).toEqual({
					Mira: 'Bob and Ana are catching up tomorrow 21:00–22:00 | Tap to join them.'
				});
				// And Ana's posts still ring: this is not her cap on "a friend is free".
				const posted = fakeSender();
				await announcePosted(db, posted.sender, insertSlot(db, ana.id, AT_FOUR, NOW).id, at(5));
				expect(posted.sent).toHaveLength(1);

				// Six hours after the first, the call that rang nobody is announced after all, once ...
				const later = NOW + OPENED_BY_OWNER_PUSH_WINDOW_MS;
				expect(Object.keys(await open(fourth.id, later))).toEqual(['Mira']);
				expect(await open(fourth.id, later + MINUTE_MS)).toEqual({});
				// ... while one that was announced stays so, and takes nothing from the new count.
				expect(await open(first.id, later + 2 * MINUTE_MS)).toEqual({});
				expect(Object.keys(await open(fifth.id, later + 3 * MINUTE_MS))).toEqual(['Mira']);
			});

			it('is not spent on an opening that would ring nobody', async () => {
				insertSubscription(db, mira, { notifyNewSlots: false }, NOW);
				const slot = call();
				expect(await open(slot.id, NOW)).toEqual({});
				expect(await open(slot.id, at(1))).toEqual({});

				subscribe(ana, mira);

				for (let i = 0; i < OPENED_PAIR_PUSH_LIMIT; i++) {
					expect(Object.keys(await open(slot.id, at(2 + i)))).toEqual(
						i === 0 ? ['Ana', 'Mira'] : ['Ana']
					);
				}
			});

			it('is apart from the owner\'s cap on "a friend is free", both ways', async () => {
				subscribe(mira);
				const post = async () => {
					const posted = insertSlot(db, ana.id, AT_FOUR, NOW);
					const { sender, sent } = fakeSender();
					await announcePosted(db, sender, posted.id, NOW);
					return sent.length;
				};

				// Ana's cap is spent, and the friends of both still hear of an opened call.
				for (let i = 0; i < POSTED_PUSH_LIMIT; i++) expect(await post()).toBe(1);
				expect(await post()).toBe(0);
				expect(Object.keys(await open(call().id, NOW))).toEqual(['Mira']);

				// And hearing of opened calls takes nothing from the cap.
				resetRateLimits();
				expect(Object.keys(await open(call().id, NOW))).toEqual(['Mira']);
				expect(Object.keys(await open(call().id, NOW))).toEqual(['Mira']);
				for (let i = 0; i < POSTED_PUSH_LIMIT; i++) expect(await post()).toBe(1);
			});
		});

		it('tells nobody when there is nothing to join: closed again, full, over, cancelled, gone', async () => {
			subscribe(ana, bob, mira, teo);
			const closedAgain = call({ openedAt: NOW });
			done(closeToMutuals(db, closedAgain.id, bob.id, NOW));
			const over = call({ startsAt: NOW - 2 * HOUR_MS, endsAt: NOW - HOUR_MS, openedAt: NOW });
			const cancelled = call({ openedAt: NOW, status: 'cancelled' });
			const noLongerFriends = call({ openedAt: NOW });
			const { sender, sent } = fakeSender();

			for (const slotId of ['no-such-slot', closedAgain.id, over.id, cancelled.id]) {
				await announceOpened(db, sender, slotId, bob.id, NOW);
			}
			// Somebody who is neither of the two cannot have opened it.
			await announceOpened(db, sender, call({ openedAt: NOW }).id, mira.id, NOW);
			// Ana and Bob stopped being friends: the slot is open again, and nobody's call.
			removeFriendship(db, ana.id, bob.id, NOW);
			await announceOpened(db, sender, noLongerFriends.id, bob.id, NOW);

			expect(sent).toEqual([]);
		});

		it('does not invite a friend of both to a call that is full', async () => {
			const more = ['Mira Two', 'Teo Two'].map((displayName) => insertUser(db, { displayName }));
			more.forEach(friendOfBoth);
			friendOfBoth(niko);
			subscribe(ana, niko);
			const slot = call({ joiners: [mira.id, teo.id, ...more.map((one) => one.id)] });
			const { sender, sent } = fakeSender();

			await announceOpened(db, sender, slot.id, bob.id, NOW);

			// Niko is a friend of both, and to him it is plainly taken.
			expect(Object.keys(told(sent))).toEqual(['Ana']);
		});
	});

	describe('announceJoined', () => {
		it('tells everyone else on the call, and each who starts it now', async () => {
			// A friend of both who is not on the call.
			friendOfBoth(niko);
			subscribe(ana, bob, mira, teo, niko);
			const slot = call({ openedAt: NOW });
			done(joinSlot(db, slot.id, teo.id, at(1)));
			done(joinSlot(db, slot.id, mira.id, at(2)));
			const { sender, sent } = fakeSender();

			await announceJoined(db, sender, slot.id, mira.id, at(2));

			// Teo does not know Mira, and reads her name on the call's page all the same.
			expect(told(sent)).toEqual({
				Ana: 'Mira is joining 18:00–19:00 | You start the call.',
				Bob: 'Mira is joining 16:00–17:00 | Ana will call you.',
				Teo: 'Mira is joining 16:00–17:00 UTC | Ana will call you.'
			});
			expect(sent[0].payload).toMatchObject({ tag: `slot-${slot.id}`, url: `/slots/${slot.id}` });
			expect(sent[0].options.topic).toBe(topicFor(slot.id));
		});

		it('respects "Activity"', async () => {
			insertSubscription(db, ana, { notifyActivity: false, notifyNewSlots: true }, NOW);
			const bobs = insertSubscription(
				db,
				bob,
				{ notifyActivity: true, notifyNewSlots: false },
				NOW
			);
			const slot = call({ joiners: [mira.id] });
			const { sender, sent } = fakeSender();

			await announceJoined(db, sender, slot.id, mira.id, NOW);

			expect(sent.map((one) => one.endpoint)).toEqual([bobs.endpoint]);
		});

		it('goes by who they are, not by what they are called: a namesake on the call is told', async () => {
			const namesake = insertUser(db, { displayName: 'Mira', tz: 'Europe/London' });
			friendOfBoth(namesake);
			insertSubscription(db, mira, {}, NOW);
			const namesakes = insertSubscription(db, namesake, {}, NOW);
			const slot = call({ joiners: [namesake.id] });
			done(joinSlot(db, slot.id, mira.id, at(1)));
			const { sender, sent } = fakeSender();

			await announceJoined(db, sender, slot.id, mira.id, at(1));

			expect(sent.map((one) => [one.endpoint, one.payload.title])).toEqual([
				[namesakes.endpoint, 'Mira is joining 16:00–17:00']
			]);
		});

		it('says nothing when they are not a joiner by now, or the call is off or over', async () => {
			subscribe(ana, bob, mira, teo);
			const leftAgain = call({ joiners: [mira.id, teo.id] });
			done(leaveSlot(db, leftAgain.id, mira.id, at(1)));
			const cancelled = call({ joiners: [mira.id, teo.id], status: 'cancelled' });
			const over = call({
				startsAt: NOW - 2 * HOUR_MS,
				endsAt: NOW - HOUR_MS,
				joiners: [mira.id, teo.id]
			});
			const { sender, sent } = fakeSender();

			for (const slotId of ['no-such-slot', leftAgain.id, cancelled.id, over.id]) {
				await announceJoined(db, sender, slotId, mira.id, at(1));
			}
			// Bob has the call; he did not join it.
			await announceJoined(db, sender, leftAgain.id, bob.id, at(1));

			expect(sent).toEqual([]);
		});
	});

	describe('announceLeft', () => {
		it('tells everyone still on the call who went, and each who starts it now', async () => {
			friendOfBoth(niko);
			subscribe(ana, bob, mira, teo, niko);
			const slot = call({ joiners: [mira.id, teo.id] });
			done(leaveSlot(db, slot.id, mira.id, at(1)));
			const { sender, sent } = fakeSender();

			await announceLeft(
				db,
				sender,
				slot.id,
				{ leftId: mira.id, promotedId: null, at: at(1) },
				at(1)
			);

			expect(told(sent)).toEqual({
				Ana: "Mira can't make it | You start the call 18:00–19:00.",
				Bob: "Mira can't make it | Ana will call you 16:00–17:00.",
				Teo: "Mira can't make it | Ana will call you 16:00–17:00 UTC."
			});
		});

		it('says the claimer calls again when the last joiner has gone', async () => {
			subscribe(ana, bob, mira);
			const slot = call({ joiners: [mira.id] });
			done(leaveSlot(db, slot.id, mira.id, at(1)));
			const { sender, sent } = fakeSender();

			await announceLeft(
				db,
				sender,
				slot.id,
				{ leftId: mira.id, promotedId: null, at: at(1) },
				at(1)
			);

			expect(told(sent)).toEqual({
				Ana: "Mira can't make it | Bob will call you 18:00–19:00.",
				Bob: "Mira can't make it | You're calling Ana 16:00–17:00."
			});
			expect(sent[0].payload).toMatchObject({ tag: `slot-${slot.id}`, url: `/slots/${slot.id}` });
		});

		it('tells nobody who came on the call after they went: their page never named them', async () => {
			subscribe(ana, bob, mira, teo);
			const slot = call({ joiners: [mira.id] });
			done(leaveSlot(db, slot.id, mira.id, at(1)));
			// In the same millisecond, and so not provably before.
			done(joinSlot(db, slot.id, teo.id, at(1)));
			const { sender, sent } = fakeSender();

			await announceLeft(
				db,
				sender,
				slot.id,
				{ leftId: mira.id, promotedId: null, at: at(1) },
				at(2)
			);

			expect(Object.keys(told(sent))).toEqual(['Ana', 'Bob']);
		});

		it('respects "Activity"', async () => {
			insertSubscription(db, ana, { notifyActivity: false, notifyNewSlots: true }, NOW);
			const bobs = insertSubscription(
				db,
				bob,
				{ notifyActivity: true, notifyNewSlots: false },
				NOW
			);
			const slot = call({ openedAt: NOW });
			const { sender, sent } = fakeSender();

			await announceLeft(
				db,
				sender,
				slot.id,
				{ leftId: mira.id, promotedId: null, at: at(1) },
				at(1)
			);

			expect(sent.map((one) => one.endpoint)).toEqual([bobs.endpoint]);
		});

		it('says nothing when they are back on the call, or the call is off or over', async () => {
			subscribe(ana, bob, mira, teo);
			const backOn = call({ joiners: [teo.id] });
			done(joinSlot(db, backOn.id, mira.id, at(2)));
			const cancelled = call({ joiners: [teo.id], status: 'cancelled' });
			const over = call({ startsAt: NOW - 2 * HOUR_MS, endsAt: NOW - HOUR_MS, joiners: [teo.id] });
			const { sender, sent } = fakeSender();

			for (const slotId of ['no-such-slot', backOn.id, cancelled.id, over.id]) {
				await announceLeft(
					db,
					sender,
					slotId,
					{ leftId: mira.id, promotedId: null, at: at(1) },
					at(2)
				);
			}
			// Nobody by that id.
			await announceLeft(
				db,
				sender,
				call({ joiners: [teo.id] }).id,
				{ leftId: 'no-such-person', promotedId: null, at: at(1) },
				at(2)
			);

			expect(sent).toEqual([]);
		});

		describe('when the claimer gave the slot back and a joiner has their place', () => {
			it('with others still on it, the owner starts the call as before', async () => {
				subscribe(ana, bob, mira, teo);
				const slot = call({ joiners: [mira.id, teo.id] });
				expect(releaseSlot(db, slot.id, bob.id, at(1))).toEqual({
					ok: true,
					value: { promotedId: mira.id }
				});
				const { sender, sent } = fakeSender();

				// The owner is not told that the slot is open again: it is not.
				await announceReleased(db, sender, slot.id, bob.id, at(1));
				expect(sent).toEqual([]);

				await announceLeft(
					db,
					sender,
					slot.id,
					{ leftId: bob.id, promotedId: mira.id, at: at(1) },
					at(1)
				);

				expect(told(sent)).toEqual({
					Ana: "Bob can't make it | You start the call 18:00–19:00.",
					Mira: "Bob can't make it | Ana will call you tomorrow 01:00–02:00.",
					Teo: "Bob can't make it | Ana will call you 16:00–17:00 UTC."
				});
			});

			it('alone with the owner, the one who has the place is told the call is theirs to make', async () => {
				subscribe(ana, bob, mira, teo);
				const slot = call({ joiners: [mira.id] });
				expect(releaseSlot(db, slot.id, bob.id, at(1))).toEqual({
					ok: true,
					value: { promotedId: mira.id }
				});
				const { sender, sent } = fakeSender();

				await announceReleased(db, sender, slot.id, bob.id, at(1));
				await announceLeft(
					db,
					sender,
					slot.id,
					{ leftId: bob.id, promotedId: mira.id, at: at(1) },
					at(1)
				);

				// Teo, a friend of both and not on it, hears nothing of this.
				expect(told(sent)).toEqual({
					Ana: "Bob can't make it | Mira will call you 18:00–19:00.",
					Mira: "You're calling Ana now | Bob can't make it tomorrow 01:00–02:00."
				});
			});

			it('says nothing once the one who had the place has given it back too', async () => {
				subscribe(ana, bob, mira, teo);
				const passedOn = call({ joiners: [mira.id, teo.id] });
				const openAgain = call({ joiners: [mira.id] });
				for (const slot of [passedOn, openAgain]) {
					done(releaseSlot(db, slot.id, bob.id, at(1)));
					done(releaseSlot(db, slot.id, mira.id, at(2)));
				}
				const { sender, sent } = fakeSender();

				for (const slot of [passedOn, openAgain]) {
					await announceLeft(
						db,
						sender,
						slot.id,
						{ leftId: bob.id, promotedId: mira.id, at: at(1) },
						at(2)
					);
				}

				expect(sent).toEqual([]);
			});
		});
	});

	describe('how often one person’s coming and going is told', () => {
		/** Mira joins at `minute` and leaves a minute later; how many messages came of each. */
		async function inAndOut(slotId: string, minute: number): Promise<[number, number]> {
			const joining = fakeSender();
			done(joinSlot(db, slotId, mira.id, at(minute)));
			await announceJoined(db, joining.sender, slotId, mira.id, at(minute));
			const leaving = fakeSender();
			done(leaveSlot(db, slotId, mira.id, at(minute + 1)));
			await announceLeft(
				db,
				leaving.sender,
				slotId,
				{ leftId: mira.id, promotedId: null, at: at(minute + 1) },
				at(minute + 1)
			);
			return [joining.sent.length, leaving.sent.length];
		}

		it('is four times per call, joining and leaving together; the rest happens and rings nobody', async () => {
			expect(SEAT_PUSH_LIMIT).toBe(4);
			subscribe(ana, bob, mira, teo);
			const slot = call({ openedAt: NOW });
			const other = call({ openedAt: NOW });

			// Ana's and Bob's phones, each time.
			expect(await inAndOut(slot.id, 1)).toEqual([2, 2]);
			expect(await inAndOut(slot.id, 3)).toEqual([2, 2]);
			expect(await inAndOut(slot.id, 5)).toEqual([0, 0]);
			expect(await inAndOut(slot.id, 7)).toEqual([0, 0]);

			// She joins once more, and is on the call for all to see, with nobody rung.
			const quiet = fakeSender();
			done(joinSlot(db, slot.id, mira.id, at(9)));
			await announceJoined(db, quiet.sender, slot.id, mira.id, at(9));
			expect(quiet.sent).toEqual([]);
			expect(getSlotForViewer(db, slot.id, ana.id, at(9))).toMatchObject({
				others: [expect.objectContaining({ name: 'Mira' })]
			});

			// The count is hers on this call: another call of hers is told of ...
			expect(await inAndOut(other.id, 10)).toEqual([2, 2]);
			// ... and so is another joiner on this one.
			const teos = fakeSender();
			done(joinSlot(db, slot.id, teo.id, at(12)));
			await announceJoined(db, teos.sender, slot.id, teo.id, at(12));
			expect(told(teos.sent)).toEqual({
				Ana: 'Teo is joining 18:00–19:00 | You start the call.',
				Bob: 'Teo is joining 16:00–17:00 | Ana will call you.',
				Mira: 'Teo is joining tomorrow 01:00–02:00 | Ana will call you.'
			});
		});

		it('does not count a claimer giving their place to a joiner', async () => {
			subscribe(ana, bob, mira, teo);
			const slot = call({ openedAt: NOW });
			expect(await inAndOut(slot.id, 1)).toEqual([2, 2]);
			expect(await inAndOut(slot.id, 3)).toEqual([2, 2]);
			// Her count is used up. She joins again, then Teo; Bob gives it back and she has it.
			done(joinSlot(db, slot.id, mira.id, at(5)));
			done(joinSlot(db, slot.id, teo.id, at(6)));
			expect(releaseSlot(db, slot.id, bob.id, at(7))).toMatchObject({
				value: { promotedId: mira.id }
			});
			// Now she gives it back in turn: who makes the call changes, and that is always told.
			expect(releaseSlot(db, slot.id, mira.id, at(8))).toMatchObject({
				value: { promotedId: teo.id }
			});
			const { sender, sent } = fakeSender();

			await announceLeft(
				db,
				sender,
				slot.id,
				{ leftId: mira.id, promotedId: teo.id, at: at(8) },
				at(8)
			);

			expect(told(sent)).toEqual({
				Ana: "Mira can't make it | Teo will call you 18:00–19:00.",
				Teo: "You're calling Ana now | Mira can't make it 16:00–17:00 UTC."
			});
		});

		it('is not spent while nobody would be told', async () => {
			const slot = call({ openedAt: NOW });
			for (const minute of [1, 3, 5]) expect(await inAndOut(slot.id, minute)).toEqual([0, 0]);

			subscribe(ana);

			expect(await inAndOut(slot.id, 7)).toEqual([1, 1]);
			expect(await inAndOut(slot.id, 9)).toEqual([1, 1]);
			expect(await inAndOut(slot.id, 11)).toEqual([0, 0]);
		});
	});

	describe('announceCancelled, with friends who had joined', () => {
		it('tells everyone it was cancelled on, each in their zone, and nobody else', async () => {
			friendOfBoth(niko);
			subscribe(ana, bob, mira, teo, niko);
			const slot = call({ joiners: [mira.id, teo.id] });
			const cancelled = cancelSlot(db, slot.id, ana.id, at(1));
			expect(cancelled).toEqual({
				ok: true,
				value: { previousClaimerId: bob.id, joinerIds: [mira.id, teo.id] }
			});
			const { sender, sent } = fakeSender();

			// Niko was not on it, whatever the caller says; and nobody is told twice.
			await announceCancelled(
				db,
				sender,
				slot.id,
				bob.id,
				[mira.id, teo.id, niko.id, ana.id, bob.id, mira.id],
				at(1)
			);

			expect(told(sent)).toEqual({
				Bob: 'Ana had to cancel 16:00–17:00 | That call is off.',
				Mira: 'Ana had to cancel tomorrow 01:00–02:00 | That call is off.',
				Teo: 'Ana had to cancel 16:00–17:00 UTC | That call is off.'
			});
		});

		it('tells no joiner who is not the owner’s friend any more', async () => {
			subscribe(bob, mira, teo);
			const slot = call({ joiners: [mira.id, teo.id], status: 'cancelled' });
			removeFriendship(db, ana.id, teo.id, at(1));
			const { sender, sent } = fakeSender();

			await announceCancelled(db, sender, slot.id, bob.id, [mira.id, teo.id], at(1));

			expect(Object.keys(told(sent))).toEqual(['Bob', 'Mira']);
		});
	});
});

// Everyone who might be listening has notifications on, with both switches, and every event is
// run for real. Two things are held for each: who was sent anything at all, and that no message
// names a person its reader could not read on the slot's page just before or just after.
describe('the whole fan-out, with every kind of bystander listening', () => {
	it('reaches only the people each event is for, and names nobody its reader could not see', async () => {
		const add = (displayName: string, tz?: string) => insertUser(db, { displayName, tz });
		const owner = add('Ana Owns-It', 'Europe/Sofia');
		const claimer = add('Bob Claims-It', 'Europe/London');
		const first = add('Mira Joins-First', 'Asia/Tokyo');
		const second = add('Teo Joins-Second');
		const fourth = add('Teo Fills-It', 'Europe/London');
		/** Joins, and then stops being the owner's friend. */
		const ex = add('Niko Was-On-It', 'Europe/London');
		const ofOwnerOnly = add('Niko Knows-Owner', 'Europe/London');
		const ofClaimerOnly = add('Niko Knows-Claimer', 'Europe/London');
		const ofAJoinerOnly = add('Teo Knows-Joiner', 'Europe/London');
		/** A friend of both the owner and the claimer who never joins. */
		const ofBoth = add('Mira Both-Friends', 'Europe/London');
		const stranger = add('Teo Nobody', 'Europe/London');
		const everyone = [
			...[owner, claimer, first, second, fourth, ex],
			...[ofOwnerOnly, ofClaimerOnly, ofAJoinerOnly, ofBoth, stranger]
		];

		addFriendship(db, owner.id, claimer.id, NOW);
		for (const person of [first, second, fourth, ex, ofBoth]) {
			addFriendship(db, owner.id, person.id, NOW);
			addFriendship(db, claimer.id, person.id, NOW);
		}
		addFriendship(db, owner.id, ofOwnerOnly.id, NOW);
		addFriendship(db, claimer.id, ofClaimerOnly.id, NOW);
		addFriendship(db, first.id, ofAJoinerOnly.id, NOW);
		const whose = new Map(
			everyone.map((person) => [
				insertSubscription(db, person, { notifyNewSlots: true, notifyActivity: true }, NOW)
					.endpoint,
				person
			])
		);

		const at = (minutes: number) => NOW + minutes * MINUTE_MS;
		/** On both slots, and so on the page of everyone who sees them. It is in no group message. */
		const NOTE = 'Walking the dog by the river';
		/** Every name on `person`'s page of the slot at `when`. */
		const namesOnPage = (slotId: string, person: User, when: number): string[] => {
			const seen = getSlotForViewer(db, slotId, person.id, when);
			if (!seen) return [];
			return [
				seen.ownerName,
				...('claimerName' in seen ? [seen.claimerName] : []),
				...('releaserName' in seen ? [seen.releaserName] : []),
				...('others' in seen ? seen.others.map((other) => other.name) : [])
			];
		};
		const pages = (slotId: string, when: number) =>
			new Map(everyone.map((person) => [person.id, namesOnPage(slotId, person, when)]));

		/** What each person heard of, in order. */
		const heard = new Map<string, string[]>(everyone.map((person) => [person.id, []]));
		let namesRuledOut = 0;

		/**
		 * One event at `when`: `change` is the rule that makes it, `announce` what the hook then
		 * runs, `expected` everyone who may be sent anything.
		 */
		async function event(
			what: string,
			slotId: string,
			when: number,
			expected: User[],
			change: () => void,
			announce: (sender: Sender) => Promise<void>
		): Promise<void> {
			const before = pages(slotId, when);
			change();
			const after = pages(slotId, when);
			const { sender, sent } = fakeSender();

			await announce(sender);

			const readers = sent.map((one) => whose.get(one.endpoint)!);
			expect(readers.map((reader) => reader.displayName).sort(), what).toEqual(
				expected.map((person) => person.displayName).sort()
			);
			for (const [index, { payload }] of sent.entries()) {
				const reader = readers[index];
				heard.get(reader.id)!.push(what);
				const text = `${payload.title} ${payload.body}`;
				expect(text, `${what}, to ${reader.displayName}`).not.toContain(NOTE);
				const onTheirPage = new Set([...before.get(reader.id)!, ...after.get(reader.id)!]);
				// It names somebody (so the check below is of something), and only from their page.
				expect(
					[...onTheirPage].some((name) => text.includes(name)),
					`${what}, to ${reader.displayName}: ${text}`
				).toBe(true);
				for (const { displayName } of everyone) {
					if (displayName === reader.displayName || onTheirPage.has(displayName)) continue;
					expect(text, `${what}, to ${reader.displayName}`).not.toContain(displayName);
					namesRuledOut++;
				}
			}
		}

		// A CALL THAT FILLS UP. Three have joined; the fourth takes the last seat.
		const full = insertSlot(
			db,
			owner.id,
			{ ...AT_FOUR, note: NOTE, claimedBy: claimer.id, joiners: [first.id, second.id, ex.id] },
			NOW
		);
		await event(
			'joined (the last seat)',
			full.id,
			at(1),
			[owner, claimer, first, second, ex],
			() => expect(joinSlot(db, full.id, fourth.id, at(1))).toMatchObject({ ok: true }),
			(sender) => announceJoined(db, sender, full.id, fourth.id, at(1))
		);
		// As if the news of its opening went out only now: to a friend of both it is plainly taken.
		await event(
			'opened (and full)',
			full.id,
			at(2),
			[owner],
			() => expect(getSlotForViewer(db, full.id, ofBoth.id, at(2))?.view).toBe('taken'),
			(sender) => announceOpened(db, sender, full.id, claimer.id, at(2))
		);
		await event(
			'left (it was full)',
			full.id,
			at(3),
			[owner, claimer, first, second, ex],
			() => expect(leaveSlot(db, full.id, fourth.id, at(3))).toMatchObject({ ok: true }),
			(sender) =>
				announceLeft(db, sender, full.id, { leftId: fourth.id, promotedId: null, at: at(3) }, at(3))
		);
		let off: ReturnType<typeof cancelSlot> | undefined;
		await event(
			'cancelled (three had joined)',
			full.id,
			at(4),
			[claimer, first, second, ex],
			() => (off = cancelSlot(db, full.id, owner.id, at(4))),
			async (sender) => {
				if (!off?.ok) throw new Error('not cancelled');
				await announceCancelled(
					db,
					sender,
					full.id,
					off.value.previousClaimerId,
					off.value.joinerIds,
					at(4)
				);
			}
		);

		// A CALL FROM ITS OPENING TO ITS END.
		const slot = insertSlot(db, owner.id, { ...AT_FOUR, note: NOTE, claimedBy: claimer.id }, NOW);
		// The note is theirs to read, also for someone who is only invited.
		expect(getSlotForViewer(db, slot.id, ofBoth.id, NOW)?.note).toBe(NOTE);
		await event(
			'opened',
			slot.id,
			at(5),
			[owner, first, second, fourth, ex, ofBoth],
			() => expect(openToMutuals(db, slot.id, claimer.id, at(5))).toMatchObject({ ok: true }),
			(sender) => announceOpened(db, sender, slot.id, claimer.id, at(5))
		);
		await event(
			'joined (the first)',
			slot.id,
			at(6),
			[owner, claimer],
			() => expect(joinSlot(db, slot.id, ex.id, at(6))).toMatchObject({ ok: true }),
			(sender) => announceJoined(db, sender, slot.id, ex.id, at(6))
		);
		await event(
			'joined (a second)',
			slot.id,
			at(7),
			[owner, claimer, ex],
			() => expect(joinSlot(db, slot.id, first.id, at(7))).toMatchObject({ ok: true }),
			(sender) => announceJoined(db, sender, slot.id, first.id, at(7))
		);
		// The owner and one who joined stop being friends: their seat goes, and there is no hook
		// to call. From here on that person was on the call and hears nothing more of it.
		expect(removeFriendship(db, owner.id, ex.id, at(8))).toBe(true);
		const heardByEx = [...heard.get(ex.id)!];
		await event(
			'joined (after the unfriending)',
			slot.id,
			at(9),
			[owner, claimer, first],
			() => expect(joinSlot(db, slot.id, second.id, at(9))).toMatchObject({ ok: true }),
			(sender) => announceJoined(db, sender, slot.id, second.id, at(9))
		);
		await event(
			'left',
			slot.id,
			at(10),
			[owner, claimer, first],
			() => expect(leaveSlot(db, slot.id, second.id, at(10))).toMatchObject({ ok: true }),
			(sender) =>
				announceLeft(
					db,
					sender,
					slot.id,
					{ leftId: second.id, promotedId: null, at: at(10) },
					at(10)
				)
		);
		await event(
			'joined (again)',
			slot.id,
			at(11),
			[owner, claimer, first],
			() => expect(joinSlot(db, slot.id, second.id, at(11))).toMatchObject({ ok: true }),
			(sender) => announceJoined(db, sender, slot.id, second.id, at(11))
		);
		await event(
			'release with promotion',
			slot.id,
			at(12),
			[owner, first, second],
			() =>
				expect(releaseSlot(db, slot.id, claimer.id, at(12))).toEqual({
					ok: true,
					value: { promotedId: first.id }
				}),
			async (sender) => {
				await announceReleased(db, sender, slot.id, claimer.id, at(12));
				await announceLeft(
					db,
					sender,
					slot.id,
					{ leftId: claimer.id, promotedId: first.id, at: at(12) },
					at(12)
				);
			}
		);
		await event(
			'cancelled',
			slot.id,
			at(13),
			[first, second],
			() => (off = cancelSlot(db, slot.id, owner.id, at(13))),
			async (sender) => {
				if (!off?.ok) throw new Error('not cancelled');
				await announceCancelled(
					db,
					sender,
					slot.id,
					off.value.previousClaimerId,
					off.value.joinerIds,
					at(13)
				);
			}
		);

		// The bystanders, over all of it.
		for (const person of [ofOwnerOnly, ofClaimerOnly, ofAJoinerOnly, stranger]) {
			expect(heard.get(person.id), person.displayName).toEqual([]);
		}
		// A friend of both who never joined: invited once, to the call that had a seat.
		expect(heard.get(ofBoth.id)).toEqual(['opened']);
		// Nothing after the unfriending.
		expect(heard.get(ex.id)).toEqual(heardByEx);
		expect(heardByEx).toContain('joined (a second)');
		expect(namesRuledOut).toBeGreaterThan(200);
	});
});

describe('when sending fails', () => {
	it('one browser’s failure does not stop the others, and a gone subscription is deleted', async () => {
		const gone = insertSubscription(db, bob, {}, NOW);
		const down = insertSubscription(db, bob, {}, NOW);
		const fine = insertSubscription(db, mira, {}, NOW);
		const slot = insertSlot(db, ana.id, AT_FOUR, NOW);
		const { sender, sent } = fakeSender((endpoint) => {
			if (endpoint === gone.endpoint) return refusal(410, 'Gone', endpoint);
			if (endpoint === down.endpoint) return new Error('Socket timeout');
			return 201;
		});

		await expect(announcePosted(db, sender, slot.id, NOW)).resolves.toBeUndefined();

		expect(sent).toHaveLength(3);
		const left = db.select().from(pushSubscriptions).all();
		expect(new Map(left.map((row) => [row.id, [row.failureCount, row.lastSuccessAt]]))).toEqual(
			new Map([
				[down.id, [1, null]],
				[fine.id, [0, NOW]]
			])
		);
	});

	it('a sender that throws instead of rejecting is a failure like any other', async () => {
		const anas = insertSubscription(db, ana, {}, NOW);
		const slot = insertSlot(db, ana.id, { ...AT_FOUR, claimedBy: bob.id }, NOW);

		await expect(
			announceClaimed(
				db,
				() => {
					throw new Error('No key set vapidDetails.publicKey');
				},
				slot.id,
				NOW
			)
		).resolves.toBeUndefined();

		expect(
			db.select().from(pushSubscriptions).where(eq(pushSubscriptions.id, anas.id)).get()
		).toMatchObject({ failureCount: 1 });
	});
});
