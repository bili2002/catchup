import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { pushSubscriptions, sessions, slots, type User } from '#lib/server/db/schema.ts';
import { addFriendship, removeFriendship } from '#lib/server/friends/index.ts';
import { fakeSender, insertSubscription, refusal } from '#lib/server/push/fixtures.ts';
import {
	announceCancelled,
	announceClaimed,
	announcePosted,
	announceReleased,
	POSTED_PUSH_LIMIT,
	POSTED_PUSH_WINDOW_MS,
	topicFor
} from '#lib/server/push/slot-events.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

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

	describe('the cap per poster', () => {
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
					body: 'Tap to see how to reach Bob.',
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

		await announceCancelled(db, sender, slot.id, mira.id, NOW);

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

		await announceCancelled(db, sender, claimed.id, bob.id, NOW);
		await announceCancelled(db, sender, unclaimed.id, null, NOW);
		// Someone who was not its claimer may not learn that it was cancelled.
		await announceCancelled(db, sender, claimed.id, mira.id, NOW);
		await announceCancelled(db, sender, 'no-such-slot', bob.id, NOW);

		expect(sent).toEqual([]);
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
