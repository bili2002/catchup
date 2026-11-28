import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { friendRequests, users, type User } from '#lib/server/db/schema.ts';
import { addFriendship, areFriends, removeFriendship } from '#lib/server/friends/index.ts';
import {
	acceptRequest,
	cancelRequest,
	declineRequest,
	INCOMING_SHOWN,
	isRequestShown,
	listRequests,
	LOOKUP_LIMIT,
	LOOKUP_WINDOW_MS,
	OUTGOING_LIMIT,
	sendRequest
} from '#lib/server/friends/requests.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

const NOW = Date.UTC(2026, 10, 28, 12, 0);

let db: Db;
let ana: User;
let teo: User;
let mira: User;

beforeEach(() => {
	resetRateLimits();
	db = createTestDb();
	ana = insertUser(db, { displayName: 'Ana', username: 'ana', phone: '+15550100' }, NOW);
	teo = insertUser(db, { displayName: 'Teo', username: 'teo.k', phone: '+15550101' }, NOW);
	mira = insertUser(db, { displayName: 'Mira', username: 'mira' }, NOW);
});

/** The refusal's code, or null when it was not refused. */
function codeOf(sent: ReturnType<typeof sendRequest>) {
	return sent.ok ? null : sent.error.code;
}

/** What came of it; throws on a refusal. */
function valueOf(sent: ReturnType<typeof sendRequest>) {
	if (!sent.ok) throw new Error(sent.error.message);
	return sent.value;
}

function rows() {
	return db.select().from(friendRequests).all();
}

/** Someone new with a username, to ask or be asked. */
function someone(index: number): User {
	return insertUser(db, { displayName: `Niko ${index}`, username: `niko${index}` }, NOW);
}

describe('sendRequest', () => {
	it('stores a request to whoever has the typed username, however it was typed', () => {
		const sent = sendRequest(db, ana.id, '  ＴＥＯ.K ', NOW);
		expect(sent).toEqual({ ok: true, value: { kind: 'sent', toId: teo.id, notify: true } });
		expect(rows()).toEqual([
			{ fromId: ana.id, toId: teo.id, createdAt: NOW, declinedAt: null, cancelledAt: null }
		]);
		expect(areFriends(db, ana.id, teo.id)).toBe(false);
	});

	it('says no one has it when nobody does, when it cannot be a username, or is reserved', () => {
		for (const typed of ['nobody.here', 'a b', '@teo', 'admin', 'x'.repeat(300)]) {
			const sent = sendRequest(db, ana.id, typed, NOW);
			expect(sent, typed).toEqual({
				ok: false,
				error: { code: 'no_one', message: 'No one has that username' }
			});
		}
		expect(rows()).toEqual([]);
	});

	it('refuses yourself and a friend', () => {
		expect(sendRequest(db, ana.id, 'ana', NOW)).toMatchObject({
			ok: false,
			error: { code: 'self', message: "That's you" }
		});
		addFriendship(db, ana.id, mira.id, NOW);
		expect(sendRequest(db, ana.id, 'mira', NOW)).toMatchObject({
			ok: false,
			error: { code: 'already_friends', message: "You're already friends" }
		});
		expect(rows()).toEqual([]);
	});

	it('asking again changes nothing and rings nobody again', () => {
		sendRequest(db, ana.id, 'teo.k', NOW);
		expect(sendRequest(db, ana.id, 'teo.k', NOW + 5)).toEqual({
			ok: true,
			value: { kind: 'sent', toId: teo.id, notify: false }
		});
		expect(rows()).toEqual([
			{ fromId: ana.id, toId: teo.id, createdAt: NOW, declinedAt: null, cancelledAt: null }
		]);
	});

	it('makes the two friends at once when the other had asked first, with no request left', () => {
		sendRequest(db, teo.id, 'ana', NOW);
		expect(sendRequest(db, ana.id, 'teo.k', NOW + 5)).toEqual({
			ok: true,
			value: { kind: 'friends', withId: teo.id }
		});
		expect(areFriends(db, ana.id, teo.id)).toBe(true);
		expect(rows()).toEqual([]);
	});

	it('two people asking each other one after the other end as friends, whatever the order', () => {
		sendRequest(db, ana.id, 'teo.k', NOW);
		const second = sendRequest(db, teo.id, 'ana', NOW);
		expect(second).toEqual({ ok: true, value: { kind: 'friends', withId: ana.id } });
		expect(rows()).toEqual([]);
	});

	it('an empty field is not a lookup', () => {
		for (let i = 0; i < LOOKUP_LIMIT + 2; i++) sendRequest(db, ana.id, '  ', NOW);
		expect(sendRequest(db, ana.id, 'teo.k', NOW).ok).toBe(true);
	});

	it(`allows ${LOOKUP_LIMIT} lookups an hour, every kind counted, then refuses until the window passes`, () => {
		addFriendship(db, ana.id, mira.id, NOW);
		const typed = ['nobody.here', 'ana', 'mira', 'teo.k', 'teo.k', 'a b'];
		for (let i = 0; i < LOOKUP_LIMIT; i++) {
			expect(codeOf(sendRequest(db, ana.id, typed[i % typed.length], NOW))).not.toBe(
				'too_many_lookups'
			);
		}
		const over = sendRequest(db, ana.id, 'niko.over', NOW);
		expect(over).toEqual({
			ok: false,
			error: { code: 'too_many_lookups', message: 'Too many tries. Try again later' }
		});
		// Somebody else is not held up by Ana's count.
		expect(sendRequest(db, teo.id, 'mira', NOW).ok).toBe(true);
		expect(codeOf(sendRequest(db, ana.id, 'nobody.here', NOW + LOOKUP_WINDOW_MS))).toBe('no_one');
	});

	it(`allows ${OUTGOING_LIMIT} waiting requests, declined ones included; cancelling frees one`, () => {
		const asked = Array.from({ length: OUTGOING_LIMIT + 1 }, (_, i) => someone(i));
		for (const [i, person] of asked.slice(0, OUTGOING_LIMIT).entries()) {
			resetRateLimits();
			expect(sendRequest(db, ana.id, person.username!, NOW + i).ok).toBe(true);
		}
		declineRequest(db, asked[0].id, ana.id, NOW);
		const over = sendRequest(db, ana.id, asked[OUTGOING_LIMIT].username!, NOW);
		expect(over).toEqual({
			ok: false,
			error: { code: 'too_many_pending', message: 'Cancel a request to send another' }
		});
		// A friend request the other had sent still goes through: it stores nothing.
		sendRequest(db, teo.id, 'ana', NOW);
		expect(valueOf(sendRequest(db, ana.id, 'teo.k', NOW))).toEqual({
			kind: 'friends',
			withId: teo.id
		});

		cancelRequest(db, ana.id, asked[0].username!, NOW);
		expect(sendRequest(db, ana.id, asked[OUTGOING_LIMIT].username!, NOW).ok).toBe(true);
	});

	it(`shows a recipient the oldest ${INCOMING_SHOWN}; later ones are stored, unrung, and show when room is made`, () => {
		const senders = Array.from({ length: INCOMING_SHOWN + 1 }, (_, i) => someone(i));
		for (const [i, sender] of senders.entries()) {
			const sent = sendRequest(db, sender.id, 'teo.k', NOW + i);
			expect(valueOf(sent)).toEqual({ kind: 'sent', toId: teo.id, notify: i < INCOMING_SHOWN });
		}
		const last = senders[INCOMING_SHOWN];
		expect(rows()).toHaveLength(INCOMING_SHOWN + 1);
		const shown = listRequests(db, teo.id).incoming;
		expect(shown).toHaveLength(INCOMING_SHOWN);
		expect(shown.map((request) => request.fromId)).toEqual(
			senders.slice(0, INCOMING_SHOWN).map((sender) => sender.id)
		);
		expect(isRequestShown(db, last.id, teo.id)).toBe(false);
		// The sender sees "Requested" like anyone else.
		expect(listRequests(db, last.id).outgoing).toEqual([{ username: 'teo.k' }]);

		declineRequest(db, teo.id, senders[0].id, NOW);
		expect(isRequestShown(db, last.id, teo.id)).toBe(true);
		expect(listRequests(db, teo.id).incoming.at(-1)?.fromId).toBe(last.id);

		// Declined ones do not count: with two declined, a new request is shown, and rings.
		declineRequest(db, teo.id, senders[1].id, NOW);
		const later = someone(INCOMING_SHOWN + 1);
		expect(valueOf(sendRequest(db, later.id, 'teo.k', NOW + 100))).toEqual({
			kind: 'sent',
			toId: teo.id,
			notify: true
		});
		expect(isRequestShown(db, later.id, teo.id)).toBe(true);
	});

	it('a full list does not stop the recipient asking a sender back, which makes them friends', () => {
		for (let i = 0; i < INCOMING_SHOWN; i++) sendRequest(db, someone(i).id, 'teo.k', NOW + i);
		sendRequest(db, ana.id, 'teo.k', NOW + 100);
		expect(valueOf(sendRequest(db, teo.id, 'ana', NOW + 200))).toEqual({
			kind: 'friends',
			withId: ana.id
		});
	});
});

describe('listRequests', () => {
	it('gives the recipient each sender’s name and username, and the sender only what they typed', () => {
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		sendRequest(db, ana.id, 'TEO.K', NOW);
		// Bob joined before usernames: he can still ask.
		db.insert(friendRequests)
			.values({ fromId: bob.id, toId: teo.id, createdAt: NOW + 1 })
			.run();

		expect(listRequests(db, teo.id)).toEqual({
			incoming: [
				{ fromId: ana.id, displayName: 'Ana', username: 'ana' },
				{ fromId: bob.id, displayName: 'Bob', username: null }
			],
			outgoing: []
		});
		expect(listRequests(db, ana.id)).toEqual({ incoming: [], outgoing: [{ username: 'teo.k' }] });
		expect(JSON.stringify(listRequests(db, ana.id))).not.toContain(teo.id);
		expect(JSON.stringify(listRequests(db, teo.id))).not.toContain('+1555');
		expect(listRequests(db, mira.id)).toEqual({ incoming: [], outgoing: [] });
	});
});

describe('acceptRequest', () => {
	it('makes the two friends and leaves no request either way', () => {
		sendRequest(db, ana.id, 'teo.k', NOW);
		// Both ways at once cannot come from `sendRequest`; accepting still clears both.
		db.insert(friendRequests).values({ fromId: teo.id, toId: ana.id, createdAt: NOW }).run();

		expect(acceptRequest(db, teo.id, ana.id, NOW + 5)).toBe(true);
		expect(areFriends(db, ana.id, teo.id)).toBe(true);
		expect(rows()).toEqual([]);
	});

	it('does nothing without a waiting request: none, cancelled, declined, or the wrong way round', () => {
		expect(acceptRequest(db, teo.id, ana.id, NOW)).toBe(false);
		sendRequest(db, ana.id, 'teo.k', NOW);
		expect(acceptRequest(db, ana.id, teo.id, NOW)).toBe(false);
		declineRequest(db, teo.id, ana.id, NOW);
		expect(acceptRequest(db, teo.id, ana.id, NOW)).toBe(false);
		cancelRequest(db, ana.id, 'teo.k', NOW);
		expect(acceptRequest(db, teo.id, ana.id, NOW)).toBe(false);
		expect(areFriends(db, ana.id, teo.id)).toBe(false);
	});
});

describe('declineRequest', () => {
	it('takes the request off the recipient’s list and leaves the sender’s as it was', () => {
		sendRequest(db, ana.id, 'teo.k', NOW);
		const before = listRequests(db, ana.id);

		declineRequest(db, teo.id, ana.id, NOW + 5);
		expect(listRequests(db, teo.id).incoming).toEqual([]);
		expect(listRequests(db, ana.id)).toEqual(before);
		// Asking again shows the same and rings nobody.
		expect(valueOf(sendRequest(db, ana.id, 'teo.k', NOW + 10))).toEqual({
			kind: 'sent',
			toId: teo.id,
			notify: false
		});
		expect(listRequests(db, teo.id).incoming).toEqual([]);
		// A second decline keeps the first date.
		declineRequest(db, teo.id, ana.id, NOW + 20);
		expect(rows()[0].declinedAt).toBe(NOW + 5);
	});

	it('the one who declined asking later makes the two friends at once', () => {
		sendRequest(db, ana.id, 'teo.k', NOW);
		declineRequest(db, teo.id, ana.id, NOW);
		expect(valueOf(sendRequest(db, teo.id, 'ana', NOW + 5))).toEqual({
			kind: 'friends',
			withId: ana.id
		});
		expect(rows()).toEqual([]);
	});
});

describe('cancelRequest', () => {
	it('takes back my request, and nobody else’s', () => {
		sendRequest(db, ana.id, 'teo.k', NOW);
		sendRequest(db, mira.id, 'teo.k', NOW);
		cancelRequest(db, teo.id, 'mira', NOW);
		cancelRequest(db, ana.id, 'nobody.here', NOW);
		expect(rows()).toHaveLength(2);

		cancelRequest(db, ana.id, 'teo.k', NOW);
		expect(rows().map((row) => row.fromId)).toEqual([mira.id]);
		expect(listRequests(db, ana.id).outgoing).toEqual([]);
		// Asked again, it is a new request, which rings.
		expect(valueOf(sendRequest(db, ana.id, 'teo.k', NOW + 5))).toMatchObject({ notify: true });
	});

	it('a declined request taken back stays hidden from both; asked again, it is still declined and rings nobody', () => {
		sendRequest(db, ana.id, 'teo.k', NOW);
		declineRequest(db, teo.id, ana.id, NOW + 1);
		cancelRequest(db, ana.id, 'teo.k', NOW + 2);
		expect(listRequests(db, ana.id).outgoing).toEqual([]);
		expect(listRequests(db, teo.id).incoming).toEqual([]);
		expect(rows()).toEqual([
			{ fromId: ana.id, toId: teo.id, createdAt: NOW, declinedAt: NOW + 1, cancelledAt: NOW + 2 }
		]);
		// Cancelling twice keeps the first time.
		cancelRequest(db, ana.id, 'teo.k', NOW + 3);
		expect(rows()[0].cancelledAt).toBe(NOW + 2);

		for (let round = 0; round < 3; round++) {
			expect(valueOf(sendRequest(db, ana.id, 'teo.k', NOW + 10))).toEqual({
				kind: 'sent',
				toId: teo.id,
				notify: false
			});
			expect(listRequests(db, ana.id).outgoing).toEqual([{ username: 'teo.k' }]);
			expect(listRequests(db, teo.id).incoming).toEqual([]);
			expect(isRequestShown(db, ana.id, teo.id)).toBe(false);
			cancelRequest(db, ana.id, 'teo.k', NOW + 20);
		}
		expect(rows()).toHaveLength(1);
		expect(rows()[0]).toMatchObject({ declinedAt: NOW + 1, createdAt: NOW });
	});

	it('a declined request taken back counts no more toward the sender’s limit, and asking again is refused when full', () => {
		const asked = Array.from({ length: OUTGOING_LIMIT }, (_, i) => someone(i));
		resetRateLimits();
		sendRequest(db, ana.id, 'teo.k', NOW);
		declineRequest(db, teo.id, ana.id, NOW);
		cancelRequest(db, ana.id, 'teo.k', NOW);
		for (const person of asked) {
			resetRateLimits();
			expect(sendRequest(db, ana.id, person.username!, NOW).ok).toBe(true);
		}
		resetRateLimits();
		expect(codeOf(sendRequest(db, ana.id, 'teo.k', NOW))).toBe('too_many_pending');
		expect(listRequests(db, ana.id).outgoing).toHaveLength(OUTGOING_LIMIT);
	});

	it('a request taken back after it was declined does not make friends of a decliner who asks later', () => {
		sendRequest(db, ana.id, 'teo.k', NOW);
		declineRequest(db, teo.id, ana.id, NOW);
		cancelRequest(db, ana.id, 'teo.k', NOW);
		// Teo's own request is a new one: Ana took hers back.
		expect(valueOf(sendRequest(db, teo.id, 'ana', NOW + 5))).toEqual({
			kind: 'sent',
			toId: ana.id,
			notify: true
		});
		expect(areFriends(db, ana.id, teo.id)).toBe(false);
		expect(listRequests(db, ana.id).incoming.map((r) => r.fromId)).toEqual([teo.id]);
		// Ana accepting it makes them friends and leaves nothing behind.
		expect(acceptRequest(db, ana.id, teo.id, NOW + 10)).toBe(true);
		expect(rows()).toEqual([]);
	});
});

describe('requests and the people in them', () => {
	it('becoming friends any way at all clears every request between the two', () => {
		for (const [from, to, declined] of [
			[ana, teo, false],
			[teo, ana, false],
			[ana, teo, true],
			[teo, ana, true]
		] as const) {
			db.insert(friendRequests)
				.values([
					{ fromId: from.id, toId: to.id, createdAt: NOW, declinedAt: declined ? NOW : null },
					{ fromId: mira.id, toId: to.id, createdAt: NOW }
				])
				.run();
			// As an invite link, a shared slot or a sign-up through a link do.
			expect(addFriendship(db, to.id, from.id, NOW)).toBe(true);
			for (const person of [ana, teo]) {
				const seen = listRequests(db, person.id);
				expect(seen.outgoing).toEqual([]);
				expect(seen.incoming.filter((r) => r.fromId !== mira.id)).toEqual([]);
			}
			expect(rows().map((row) => row.fromId)).toEqual([mira.id]);
			removeFriendship(db, ana.id, teo.id, NOW);
			db.delete(friendRequests).run();
		}
	});

	it('unfriending clears any request between the two, either way', () => {
		addFriendship(db, ana.id, teo.id, NOW);
		db.insert(friendRequests)
			.values([
				{ fromId: ana.id, toId: teo.id, createdAt: NOW },
				{ fromId: teo.id, toId: ana.id, createdAt: NOW, declinedAt: NOW },
				{ fromId: mira.id, toId: ana.id, createdAt: NOW }
			])
			.run();
		removeFriendship(db, teo.id, ana.id, NOW);
		expect(rows().map((row) => row.fromId)).toEqual([mira.id]);
	});

	it('removing somebody who is not a friend leaves their request as it was', () => {
		sendRequest(db, ana.id, 'teo.k', NOW);
		expect(removeFriendship(db, teo.id, ana.id, NOW)).toBe(false);
		expect(listRequests(db, ana.id).outgoing).toEqual([{ username: 'teo.k' }]);
		expect(listRequests(db, teo.id).incoming.map((r) => r.fromId)).toEqual([ana.id]);
	});

	it('go with a person who is deleted, sender or recipient', () => {
		sendRequest(db, ana.id, 'teo.k', NOW);
		sendRequest(db, teo.id, 'mira', NOW);
		sendRequest(db, mira.id, 'ana', NOW);
		db.delete(users).where(eq(users.id, teo.id)).run();
		expect(rows().map((row) => [row.fromId, row.toId])).toEqual([[mira.id, ana.id]]);
	});

	it('nobody can be stored as asking themselves', () => {
		expect(() =>
			db.insert(friendRequests).values({ fromId: ana.id, toId: ana.id, createdAt: NOW }).run()
		).toThrow(/CHECK/);
	});
});
