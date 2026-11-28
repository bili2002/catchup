import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { sessions, users, type User } from '#lib/server/db/schema.ts';
import { addFriendship, removeFriendship } from '#lib/server/friends/index.ts';
import {
	acceptRequest,
	cancelRequest,
	declineRequest,
	INCOMING_SHOWN,
	sendRequest
} from '#lib/server/friends/requests.ts';
import {
	announceAccepted,
	announceRequested,
	REQUEST_PUSH_TTL_SECONDS,
	REQUEST_PUSH_WINDOW_MS,
	requestTopicFor
} from '#lib/server/push/friend-events.ts';
import { fakeSender, insertSubscription } from '#lib/server/push/fixtures.ts';
import { chatTopicFor, topicFor } from '#lib/server/push/slot-events.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

const NOW = Date.UTC(2026, 10, 28, 12, 0);

let db: Db;
let ana: User;
let teo: User;

beforeEach(() => {
	resetRateLimits();
	db = createTestDb();
	ana = insertUser(db, { displayName: 'Ana', username: 'ana' }, NOW);
	teo = insertUser(db, { displayName: 'Teo', username: 'teo.k' }, NOW);
});

/** Ana asks Teo, through the rules (a lookup of Ana's, well under her hourly count). */
function anaAsksTeo(when = NOW): void {
	const sent = sendRequest(db, ana.id, 'teo.k', when);
	if (!sent.ok) throw new Error(sent.error.message);
}

describe('announceRequested', () => {
	it('tells the recipient’s browsers who asked, on the request’s own tag and topic', async () => {
		const phone = insertSubscription(db, teo, {}, NOW);
		insertSubscription(db, ana, {}, NOW);
		anaAsksTeo();
		const { sender, sent } = fakeSender();

		await announceRequested(db, sender, ana.id, teo.id, NOW);

		expect(sent).toEqual([
			{
				endpoint: phone.endpoint,
				payload: {
					title: 'Ana wants to connect',
					body: '',
					tag: `request-${ana.id}`,
					url: '/friends'
				},
				options: { ttlSeconds: REQUEST_PUSH_TTL_SECONDS, topic: requestTopicFor(ana.id) }
			}
		]);
		expect(requestTopicFor(ana.id)).toHaveLength(32);
		expect(requestTopicFor(ana.id)).not.toBe(topicFor(ana.id));
		expect(requestTopicFor(ana.id)).not.toBe(chatTopicFor(ana.id));
		expect(requestTopicFor(ana.id)).not.toContain(ana.id);
	});

	it('obeys "Activity" only, and skips a browser that signed out', async () => {
		insertSubscription(db, teo, { notifyActivity: false }, NOW);
		const out = insertSubscription(db, teo, {}, NOW);
		db.update(sessions).set({ revokedAt: NOW }).where(eq(sessions.id, out.sessionId)).run();
		const newSlotsOff = insertSubscription(db, teo, { notifyNewSlots: false }, NOW);
		anaAsksTeo();
		const { sender, sent } = fakeSender();

		await announceRequested(db, sender, ana.id, teo.id, NOW);
		expect(sent.map((one) => one.endpoint)).toEqual([newSlotsOff.endpoint]);
	});

	it('tells nobody about a request that is no longer waiting, or about the wrong person', async () => {
		insertSubscription(db, teo, {}, NOW);
		insertSubscription(db, ana, {}, NOW);
		const { sender, sent } = fakeSender();

		// Never asked; asked the other way round (the actor is never told).
		await announceRequested(db, sender, ana.id, teo.id, NOW);
		anaAsksTeo();
		await announceRequested(db, sender, teo.id, ana.id, NOW);
		await announceRequested(db, sender, ana.id, ana.id, NOW);
		// Cancelled, declined, accepted already.
		cancelRequest(db, ana.id, 'teo.k', NOW);
		await announceRequested(db, sender, ana.id, teo.id, NOW);
		anaAsksTeo();
		declineRequest(db, teo.id, ana.id, NOW);
		await announceRequested(db, sender, ana.id, teo.id, NOW);
		cancelRequest(db, ana.id, 'teo.k', NOW);
		anaAsksTeo();
		acceptRequest(db, teo.id, ana.id, NOW);
		await announceRequested(db, sender, ana.id, teo.id, NOW);

		expect(sent).toEqual([]);
	});

	it(`tells nobody about a request beyond the ${INCOMING_SHOWN} the recipient is shown`, async () => {
		insertSubscription(db, teo, {}, NOW);
		for (let i = 0; i < INCOMING_SHOWN; i++) {
			const niko = insertUser(db, { displayName: `Niko ${i}`, username: `niko${i}` }, NOW);
			sendRequest(db, niko.id, 'teo.k', NOW + i);
		}
		anaAsksTeo(NOW + 100);
		const { sender, sent } = fakeSender();
		await announceRequested(db, sender, ana.id, teo.id, NOW + 100);
		expect(sent).toEqual([]);
	});

	it('rings one recipient once a day per sender, counting only when somebody was rung', async () => {
		anaAsksTeo();
		const { sender, sent } = fakeSender();
		// Nobody to ring yet: nothing counted.
		await announceRequested(db, sender, ana.id, teo.id, NOW);
		insertSubscription(db, teo, {}, NOW);

		await announceRequested(db, sender, ana.id, teo.id, NOW);
		cancelRequest(db, ana.id, 'teo.k', NOW);
		anaAsksTeo(NOW + 1000);
		await announceRequested(db, sender, ana.id, teo.id, NOW + 1000);
		expect(sent).toHaveLength(1);

		// Another sender is counted on their own.
		const mira = insertUser(db, { displayName: 'Mira', username: 'mira' }, NOW);
		sendRequest(db, mira.id, 'teo.k', NOW);
		await announceRequested(db, sender, mira.id, teo.id, NOW);
		expect(sent).toHaveLength(2);

		// Ana asking somebody else rings them: the count is per recipient.
		insertSubscription(db, mira, {}, NOW);
		sendRequest(db, ana.id, 'mira', NOW);
		await announceRequested(db, sender, ana.id, mira.id, NOW);
		expect(sent).toHaveLength(3);

		await announceRequested(db, sender, ana.id, teo.id, NOW + REQUEST_PUSH_WINDOW_MS);
		expect(sent).toHaveLength(4);
	});

	it('cleans the name for a locked screen', async () => {
		insertSubscription(db, teo, {}, NOW);
		db.update(users)
			.set({ displayName: 'Ana‮ Teo had to cancel' })
			.where(eq(users.id, ana.id))
			.run();
		anaAsksTeo();
		const { sender, sent } = fakeSender();
		await announceRequested(db, sender, ana.id, teo.id, NOW);
		expect(sent[0].payload.title).toBe('Ana Teo had to cancel wants to connect');
	});
});

describe('announceAccepted', () => {
	it('tells the one who asked, while the two are friends', async () => {
		const phone = insertSubscription(db, ana, {}, NOW);
		insertSubscription(db, teo, {}, NOW);
		insertSubscription(db, ana, { notifyActivity: false }, NOW);
		anaAsksTeo();
		acceptRequest(db, teo.id, ana.id, NOW);
		const { sender, sent } = fakeSender();

		await announceAccepted(db, sender, teo.id, ana.id, NOW);
		expect(sent).toEqual([
			{
				endpoint: phone.endpoint,
				payload: { title: 'Teo accepted', body: '', tag: `request-${teo.id}`, url: '/friends' },
				options: { ttlSeconds: REQUEST_PUSH_TTL_SECONDS, topic: requestTopicFor(teo.id) }
			}
		]);

		removeFriendship(db, ana.id, teo.id, NOW);
		await announceAccepted(db, sender, teo.id, ana.id, NOW);
		expect(sent).toHaveLength(1);
	});

	it('tells nobody when the two are not friends', async () => {
		insertSubscription(db, ana, {}, NOW);
		const { sender, sent } = fakeSender();
		await announceAccepted(db, sender, teo.id, ana.id, NOW);
		addFriendship(db, ana.id, ana.id, NOW);
		await announceAccepted(db, sender, ana.id, ana.id, NOW);
		expect(sent).toEqual([]);
	});
});
