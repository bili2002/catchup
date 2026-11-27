import { eq, or } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { friendships, slots, type User } from '#lib/server/db/schema.ts';
import { addFriendship, removeFriendship } from '#lib/server/friends/index.ts';
import {
	cancelSlot,
	closeToMutuals,
	GROUP_MAX_PEOPLE,
	joinSlot,
	leaveSlot,
	openToMutuals,
	releaseSlot
} from '#lib/server/slots/index.ts';
import { joinersOf, peopleOnCall } from '#lib/server/slots/seats.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const HOUR = 60 * 60 * 1000;

/**
 * Ana and Bob are friends, and Mira and Teo are friends with both of them (their mutual
 * friends). Of the two "only" people each knows just the one. Niko knows nobody.
 */
function people(db: Db) {
	const person = (displayName: string) => insertUser(db, { displayName }, NOW);
	const [ana, bob, mira, teo, niko] = ['Ana', 'Bob', 'Mira', 'Teo', 'Niko'].map(person);
	const onlyAnas = person('Friend of Ana only');
	const onlyBobs = person('Friend of Bob only');
	addFriendship(db, ana.id, bob.id, NOW);
	for (const mutual of [mira, teo]) befriendBoth(db, mutual, ana, bob);
	addFriendship(db, onlyAnas.id, ana.id, NOW);
	addFriendship(db, onlyBobs.id, bob.id, NOW);
	return { ana, bob, mira, teo, niko, onlyAnas, onlyBobs };
}

function befriendBoth(db: Db, person: User, a: User, b: User) {
	addFriendship(db, person.id, a.id, NOW);
	addFriendship(db, person.id, b.id, NOW);
}

/** `count` more people who are friends with both `a` and `b`. */
function mutualFriends(db: Db, a: User, b: User, count: number) {
	return Array.from({ length: count }, (_, index) => {
		const person = insertUser(db, { displayName: `Mutual friend ${index + 1}` }, NOW);
		befriendBoth(db, person, a, b);
		return person;
	});
}

function stored(db: Db, id: string) {
	return db.select().from(slots).where(eq(slots.id, id)).get()!;
}

function joinerIds(db: Db, slotId: string) {
	return joinersOf(db, slotId).map((joiner) => joiner.userId);
}

function code(result: { ok: boolean; error?: { code: string } }) {
	return result.ok ? 'ok' : result.error?.code;
}

/** Ends the friendship without `removeFriendship`, which would tidy the slots up as well. */
function dropFriendshipsOf(db: Db, userId: string) {
	db.delete(friendships)
		.where(or(eq(friendships.userA, userId), eq(friendships.userB, userId)))
		.run();
}

const GONE = { ok: false, error: { code: 'not_found', message: "That one's gone" } };
const NOT_VISIBLE = {
	ok: false,
	error: { code: 'not_visible', message: "That one's gone — see who else is free" }
};
const NOT_JOINED = {
	ok: false,
	error: { code: 'not_joined', message: "You're not on this one any more" }
};

describe('openToMutuals', () => {
	it('lets the owner open a claimed slot, and changes nothing else on it', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);

		expect(openToMutuals(db, slot.id, ana.id, NOW + 5)).toEqual({
			ok: true,
			value: { firstTime: true }
		});
		expect(stored(db, slot.id)).toEqual({ ...slot, openedAt: NOW + 5 });
		expect(joinerIds(db, slot.id)).toEqual([]);
	});

	it('lets the claimer open it too', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);

		expect(openToMutuals(db, slot.id, bob.id, NOW + 5)).toEqual({
			ok: true,
			value: { firstTime: true }
		});
		expect(stored(db, slot.id).openedAt).toBe(NOW + 5);
	});

	it('is done once: a second tap, by either of the two, succeeds and changes nothing', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		openToMutuals(db, slot.id, ana.id, NOW + 5);

		for (const again of [ana, bob]) {
			expect(openToMutuals(db, slot.id, again.id, NOW + 9)).toEqual({
				ok: true,
				value: { firstTime: false }
			});
		}
		expect(stored(db, slot.id).openedAt).toBe(NOW + 5);
	});

	it('counts as the first time again after it was closed', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		openToMutuals(db, slot.id, ana.id, NOW + 5);
		closeToMutuals(db, slot.id, bob.id, NOW + 6);

		expect(openToMutuals(db, slot.id, bob.id, NOW + 7)).toEqual({
			ok: true,
			value: { firstTime: true }
		});
	});

	it('is for the two people of the call only: anyone else gets the answer for a made-up id', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, niko, onlyAnas } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [teo.id] }, NOW);
		const fresh = insertSlot(db, ana.id, { startsAt: NOW + 3 * HOUR, claimedBy: bob.id }, NOW);

		const answers = [
			// A joiner is on the call, but opening and closing is not theirs.
			openToMutuals(db, slot.id, teo.id, NOW),
			openToMutuals(db, fresh.id, mira.id, NOW),
			openToMutuals(db, fresh.id, onlyAnas.id, NOW),
			openToMutuals(db, fresh.id, niko.id, NOW),
			openToMutuals(db, 'no-such-slot', ana.id, NOW)
		];

		for (const answer of answers) expect(answer).toEqual(GONE);
		expect(stored(db, fresh.id)).toEqual(fresh);
	});

	it('refuses a slot nobody holds, a cancelled one and one that is over, saying which', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const open = insertSlot(db, ana.id, {}, NOW);
		const cancelled = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW + 3 * HOUR, status: 'cancelled', claimedBy: bob.id },
			NOW
		);
		const over = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id },
			NOW - HOUR
		);

		expect(openToMutuals(db, open.id, ana.id, NOW)).toEqual({
			ok: false,
			error: { code: 'not_claimed', message: 'Nobody has this one at the moment' }
		});
		// Bob gave it back, or never had it: an open slot is not his to open.
		expect(openToMutuals(db, open.id, bob.id, NOW)).toEqual(GONE);
		for (const one of [ana, bob]) {
			expect(openToMutuals(db, cancelled.id, one.id, NOW)).toEqual({
				ok: false,
				error: { code: 'cancelled', message: 'This one was already cancelled' }
			});
			expect(openToMutuals(db, over.id, one.id, NOW)).toEqual({
				ok: false,
				error: { code: 'ended', message: 'This one has already ended' }
			});
		}
		for (const slot of [open, cancelled, over]) expect(stored(db, slot.id)).toEqual(slot);
	});

	it('can be opened until the last millisecond', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW + 1, claimedBy: bob.id },
			NOW - HOUR
		);
		expect(code(openToMutuals(db, slot.id, bob.id, NOW))).toBe('ok');
	});

	it('is refused, as if the slot were gone, once the two are no longer friends', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		dropFriendshipsOf(db, bob.id);

		for (const one of [ana, bob]) {
			expect(openToMutuals(db, slot.id, one.id, NOW)).toEqual(GONE);
			expect(closeToMutuals(db, slot.id, one.id, NOW)).toEqual(GONE);
		}
		expect(stored(db, slot.id)).toEqual(slot);
	});
});

describe('openToMutuals and closeToMutuals, asked by someone who was on the call', () => {
	it('answer a former claimer and a former joiner as they answer a made-up id, on a cancelled slot and on one that is over', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const cancelled = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id] }, NOW);
		cancelSlot(db, cancelled.id, ana.id, NOW);
		const over = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id, joiners: [mira.id] },
			NOW - HOUR
		);
		// While Bob is Ana's friend he is told which it is.
		for (const rule of [openToMutuals, closeToMutuals]) {
			expect(code(rule(db, cancelled.id, bob.id, NOW))).toBe('cancelled');
			expect(code(rule(db, over.id, bob.id, NOW))).toBe('ended');
		}

		// Neither slot is live, so unfriending leaves both exactly as they are.
		removeFriendship(db, ana.id, bob.id, NOW);
		removeFriendship(db, ana.id, mira.id, NOW);

		for (const slot of [cancelled, over]) {
			expect(stored(db, slot.id).claimedBy).toBe(bob.id);
			expect(joinerIds(db, slot.id)).toEqual([mira.id]);
			for (const former of [bob, mira]) {
				expect(openToMutuals(db, slot.id, former.id, NOW)).toEqual(GONE);
				expect(closeToMutuals(db, slot.id, former.id, NOW)).toEqual(GONE);
			}
		}
		expect(openToMutuals(db, 'no-such-slot', bob.id, NOW)).toEqual(GONE);
	});
});

describe('closeToMutuals', () => {
	it('closes a slot nobody joined and leaves no trace that it was ever open', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const neverOpened = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		openToMutuals(db, neverOpened.id, ana.id, NOW + 5);

		expect(closeToMutuals(db, neverOpened.id, ana.id, NOW + 9)).toEqual({
			ok: true,
			value: undefined
		});

		expect(stored(db, neverOpened.id)).toEqual(neverOpened);
		expect(joinerIds(db, neverOpened.id)).toEqual([]);
	});

	it('lets either of the two close what the other opened', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);

		expect(code(closeToMutuals(db, slot.id, bob.id, NOW + 1))).toBe('ok');
		expect(stored(db, slot.id).openedAt).toBe(null);
	});

	it('answers the same for a slot that is not open, so nothing tells the two cases apart', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);

		expect(closeToMutuals(db, slot.id, ana.id, NOW)).toEqual({ ok: true, value: undefined });
		expect(stored(db, slot.id)).toEqual(slot);
	});

	it('is refused once someone has joined, and possible again when they have left', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);
		joinSlot(db, slot.id, mira.id, NOW + 1);

		for (const one of [ana, bob]) {
			expect(closeToMutuals(db, slot.id, one.id, NOW + 2)).toEqual({
				ok: false,
				error: { code: 'has_joiners', message: 'Someone has already joined' }
			});
		}
		expect(stored(db, slot.id).openedAt).toBe(NOW);
		expect(joinerIds(db, slot.id)).toEqual([mira.id]);

		leaveSlot(db, slot.id, mira.id, NOW + 3);
		expect(code(closeToMutuals(db, slot.id, ana.id, NOW + 4))).toBe('ok');
		expect(stored(db, slot.id).openedAt).toBe(null);
	});

	it('is for the two people of the call only, with the refusals `openToMutuals` gives', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, niko } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [teo.id] }, NOW);
		const opened = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW + 3 * HOUR, claimedBy: bob.id, openedAt: NOW },
			NOW
		);
		const open = insertSlot(db, ana.id, { startsAt: NOW + 5 * HOUR }, NOW);
		const cancelled = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW + 7 * HOUR, status: 'cancelled', claimedBy: bob.id, openedAt: NOW },
			NOW
		);
		const over = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id, openedAt: NOW - HOUR },
			NOW - HOUR
		);

		expect(closeToMutuals(db, slot.id, teo.id, NOW)).toEqual(GONE);
		expect(closeToMutuals(db, opened.id, mira.id, NOW)).toEqual(GONE);
		expect(closeToMutuals(db, opened.id, niko.id, NOW)).toEqual(GONE);
		expect(closeToMutuals(db, 'no-such-slot', ana.id, NOW)).toEqual(GONE);
		expect(code(closeToMutuals(db, open.id, ana.id, NOW))).toBe('not_claimed');
		expect(code(closeToMutuals(db, cancelled.id, bob.id, NOW))).toBe('cancelled');
		expect(code(closeToMutuals(db, over.id, ana.id, NOW))).toBe('ended');
		for (const before of [slot, opened, open, cancelled, over]) {
			expect(stored(db, before.id)).toEqual(before);
		}
	});
});

describe('joinSlot', () => {
	it('seats a friend of both the owner and the claimer on an opened catch-up', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);

		expect(joinSlot(db, slot.id, mira.id, NOW + 5)).toEqual({ ok: true, value: undefined });
		expect(joinSlot(db, slot.id, teo.id, NOW + 7)).toEqual({ ok: true, value: undefined });

		expect(peopleOnCall(db, slot.id)).toEqual([
			{ userId: ana.id, role: 'owner', since: NOW },
			{ userId: bob.id, role: 'claimer', since: NOW },
			{ userId: mira.id, role: 'joiner', since: NOW + 5 },
			{ userId: teo.id, role: 'joiner', since: NOW + 7 }
		]);
		// The slot itself is as it was.
		expect(stored(db, slot.id)).toEqual(slot);
	});

	it('gives one answer, that of a made-up id, to everyone who may not see it as joinable', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, onlyAnas, onlyBobs } = people(db);
		const opened = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);
		const notOpened = insertSlot(db, ana.id, { startsAt: NOW + 3 * HOUR, claimedBy: bob.id }, NOW);
		const open = insertSlot(db, ana.id, { startsAt: NOW + 5 * HOUR }, NOW);
		const cancelled = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW + 7 * HOUR, status: 'cancelled', claimedBy: bob.id, openedAt: NOW },
			NOW
		);

		const answers = [
			joinSlot(db, 'no-such-slot', mira.id, NOW),
			// A friend of only one of the two, and a friend of neither.
			joinSlot(db, opened.id, onlyAnas.id, NOW),
			joinSlot(db, opened.id, onlyBobs.id, NOW),
			joinSlot(db, opened.id, niko.id, NOW),
			// A mutual friend, on a catch-up that is not there to join.
			joinSlot(db, notOpened.id, mira.id, NOW),
			joinSlot(db, open.id, mira.id, NOW),
			joinSlot(db, cancelled.id, mira.id, NOW)
		];

		for (const answer of answers) expect(answer).toEqual(NOT_VISIBLE);
		for (const slot of [opened, notOpened, open, cancelled]) {
			expect(joinerIds(db, slot.id)).toEqual([]);
		}
	});

	it('has six seats: the fourth joiner gets in, the fifth is told it is full', () => {
		const db = createTestDb();
		const { ana, bob, niko, onlyAnas, onlyBobs } = people(db);
		const [first, second, third, fourth, fifth] = mutualFriends(db, ana, bob, 5);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);

		for (const joiner of [first, second, third, fourth]) {
			expect(code(joinSlot(db, slot.id, joiner.id, NOW + 1))).toBe('ok');
		}
		expect(peopleOnCall(db, slot.id)).toHaveLength(GROUP_MAX_PEOPLE);

		expect(joinSlot(db, slot.id, fifth.id, NOW + 2)).toEqual({
			ok: false,
			error: { code: 'full', message: 'This one filled up a moment ago' }
		});
		expect(joinerIds(db, slot.id)).not.toContain(fifth.id);
		expect(peopleOnCall(db, slot.id)).toHaveLength(GROUP_MAX_PEOPLE);
		// Only a friend of both learns that it is full: nobody else learns that it is there.
		for (const other of [onlyAnas, onlyBobs, niko]) {
			expect(joinSlot(db, slot.id, other.id, NOW + 2)).toEqual(NOT_VISIBLE);
		}

		// A seat given up is a seat again.
		leaveSlot(db, slot.id, second.id, NOW + 3);
		expect(code(joinSlot(db, slot.id, fifth.id, NOW + 4))).toBe('ok');
		expect(peopleOnCall(db, slot.id)).toHaveLength(GROUP_MAX_PEOPLE);
	});

	it('answers "already joined" to a second tap, and to the owner and the claimer', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);
		joinSlot(db, slot.id, mira.id, NOW + 1);

		for (const onIt of [mira, ana, bob]) {
			expect(joinSlot(db, slot.id, onIt.id, NOW + 2)).toEqual({
				ok: false,
				error: { code: 'already_joined', message: "You're already on this one" }
			});
		}
		expect(joinersOf(db, slot.id)).toEqual([{ userId: mira.id, name: 'Mira', joinedAt: NOW + 1 }]);
	});

	it('still answers "already joined" to a full catch-up’s own joiner', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const four = mutualFriends(db, ana, bob, 4);
		const slot = insertSlot(
			db,
			ana.id,
			{ claimedBy: bob.id, joiners: four.map((person) => person.id) },
			NOW
		);

		expect(code(joinSlot(db, slot.id, four[3].id, NOW + 9))).toBe('already_joined');
	});

	it('can be joined until the last millisecond, and after that says so only to those who could see it', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, onlyAnas } = people(db);
		const slot = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW + 1, claimedBy: bob.id, openedAt: NOW - HOUR },
			NOW - HOUR
		);

		expect(code(joinSlot(db, slot.id, mira.id, NOW))).toBe('ok');

		const ended = { ok: false, error: { code: 'ended', message: 'This one has already ended' } };
		expect(joinSlot(db, slot.id, teo.id, NOW + 1)).toEqual(ended);
		expect(joinSlot(db, slot.id, mira.id, NOW + 1)).toEqual(ended);
		expect(joinSlot(db, slot.id, ana.id, NOW + 1)).toEqual(ended);
		expect(joinSlot(db, slot.id, onlyAnas.id, NOW + 1)).toEqual(NOT_VISIBLE);
		expect(joinerIds(db, slot.id)).toEqual([mira.id]);
	});

	it('goes by the friendships of that moment: unfriending either of the two closes the door', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);
		removeFriendship(db, mira.id, bob.id, NOW);
		removeFriendship(db, teo.id, ana.id, NOW);

		expect(joinSlot(db, slot.id, mira.id, NOW)).toEqual(NOT_VISIBLE);
		expect(joinSlot(db, slot.id, teo.id, NOW)).toEqual(NOT_VISIBLE);

		addFriendship(db, mira.id, bob.id, NOW);
		expect(code(joinSlot(db, slot.id, mira.id, NOW))).toBe('ok');
	});

	it('asks for a friend of the CURRENT claimer once someone else has taken that place', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		// A friend of Ana and Mira who does not know Bob.
		const lateFriend = insertUser(db, { displayName: 'Friend of Ana and Mira' }, NOW);
		befriendBoth(db, lateFriend, ana, mira);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id] }, NOW);
		expect(joinSlot(db, slot.id, lateFriend.id, NOW + 5)).toEqual(NOT_VISIBLE);

		// Bob gives it back, Mira is in his place.
		expect(releaseSlot(db, slot.id, bob.id, NOW + 6)).toEqual({
			ok: true,
			value: { promotedId: mira.id }
		});

		expect(code(joinSlot(db, slot.id, lateFriend.id, NOW + 7))).toBe('ok');
		// Teo knows Ana and Bob, not Mira: no longer a friend of both of the two.
		expect(joinSlot(db, slot.id, teo.id, NOW + 7)).toEqual(NOT_VISIBLE);
		// Bob knows both Ana and Mira: he may come back, as a joiner this time.
		expect(code(joinSlot(db, slot.id, bob.id, NOW + 8))).toBe('ok');
		expect(joinerIds(db, slot.id)).toEqual([lateFriend.id, bob.id]);
	});

	it('answers a former claimer and a former joiner as it answers a made-up id, on a cancelled slot and on one that is over', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const cancelled = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id] }, NOW);
		cancelSlot(db, cancelled.id, ana.id, NOW);
		const over = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id, joiners: [mira.id] },
			NOW - HOUR
		);
		// One that ended without ever having been opened, too.
		const overForTwo = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id },
			NOW - HOUR
		);
		// While they are Ana's friends, the people who were on it are told that it is over.
		expect(code(joinSlot(db, over.id, bob.id, NOW))).toBe('ended');
		expect(code(joinSlot(db, over.id, mira.id, NOW))).toBe('ended');
		expect(code(joinSlot(db, overForTwo.id, bob.id, NOW))).toBe('ended');

		// Neither slot is live, so unfriending leaves them exactly as they are.
		removeFriendship(db, ana.id, bob.id, NOW);
		removeFriendship(db, ana.id, mira.id, NOW);

		for (const slot of [cancelled, over]) {
			expect(stored(db, slot.id).claimedBy).toBe(bob.id);
			expect(joinerIds(db, slot.id)).toEqual([mira.id]);
			expect(joinSlot(db, slot.id, bob.id, NOW)).toEqual(NOT_VISIBLE);
			expect(joinSlot(db, slot.id, mira.id, NOW)).toEqual(NOT_VISIBLE);
		}
		expect(joinSlot(db, overForTwo.id, bob.id, NOW)).toEqual(NOT_VISIBLE);
		expect(joinSlot(db, 'no-such-slot', bob.id, NOW)).toEqual(NOT_VISIBLE);
	});

	it('cannot be used on a slot that went back to open, even by someone who was on it', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);
		releaseSlot(db, slot.id, bob.id, NOW + 1);

		expect(joinSlot(db, slot.id, mira.id, NOW + 2)).toEqual(NOT_VISIBLE);
		expect(joinSlot(db, slot.id, bob.id, NOW + 2)).toEqual(NOT_VISIBLE);
	});
});

describe('leaveSlot', () => {
	it('frees the joiner’s seat and leaves everything else as it was', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id, teo.id] }, NOW);

		expect(leaveSlot(db, slot.id, mira.id, NOW + 5)).toEqual({ ok: true, value: undefined });

		expect(joinerIds(db, slot.id)).toEqual([teo.id]);
		// Still claimed by Bob and still opened, also when the last joiner goes.
		expect(stored(db, slot.id)).toEqual(slot);
		expect(code(leaveSlot(db, slot.id, teo.id, NOW + 6))).toBe('ok');
		expect(stored(db, slot.id)).toEqual(slot);
		expect(joinerIds(db, slot.id)).toEqual([]);
	});

	it('answers "already done" to a second leave and to anyone without a joiner’s seat', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, niko } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id, teo.id] }, NOW);
		leaveSlot(db, slot.id, mira.id, NOW + 1);

		const answers = [
			leaveSlot(db, slot.id, mira.id, NOW + 2),
			// The owner cancels and the claimer gives back; neither "leaves".
			leaveSlot(db, slot.id, ana.id, NOW + 2),
			leaveSlot(db, slot.id, bob.id, NOW + 2),
			leaveSlot(db, slot.id, niko.id, NOW + 2),
			leaveSlot(db, 'no-such-slot', teo.id, NOW + 2)
		];

		for (const answer of answers) expect(answer).toEqual(NOT_JOINED);
		expect(stored(db, slot.id)).toEqual(slot);
		expect(joinerIds(db, slot.id)).toEqual([teo.id]);
	});

	it('changes nothing when someone promoted to claimer taps a stale "can’t make it"', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id] }, NOW);
		releaseSlot(db, slot.id, bob.id, NOW + 1);

		expect(leaveSlot(db, slot.id, mira.id, NOW + 2)).toEqual(NOT_JOINED);
		expect(stored(db, slot.id)).toMatchObject({ status: 'claimed', claimedBy: mira.id });
	});

	it('keeps a joiner on a cancelled slot and on one that is over, saying which it is', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const cancelled = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id] }, NOW);
		cancelSlot(db, cancelled.id, ana.id, NOW + 1);
		const over = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id, joiners: [mira.id] },
			NOW - HOUR
		);

		expect(leaveSlot(db, cancelled.id, mira.id, NOW + 2)).toEqual({
			ok: false,
			error: { code: 'cancelled', message: 'This one was already cancelled' }
		});
		expect(leaveSlot(db, over.id, mira.id, NOW)).toEqual({
			ok: false,
			error: { code: 'ended', message: 'This one has already ended' }
		});
		expect(joinerIds(db, cancelled.id)).toEqual([mira.id]);
		expect(joinerIds(db, over.id)).toEqual([mira.id]);
	});

	it('can be left until the last millisecond', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW + 1, claimedBy: bob.id, joiners: [mira.id] },
			NOW - HOUR
		);
		expect(code(leaveSlot(db, slot.id, mira.id, NOW))).toBe('ok');
	});

	it('says nothing about a cancelled slot, or one that is over, to a joiner who is no longer the owner’s friend', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const cancelled = insertSlot(
			db,
			ana.id,
			{ status: 'cancelled', claimedBy: bob.id, joiners: [mira.id] },
			NOW
		);
		const over = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id, joiners: [mira.id] },
			NOW - HOUR
		);
		removeFriendship(db, ana.id, mira.id, NOW);

		expect(leaveSlot(db, cancelled.id, mira.id, NOW)).toEqual(NOT_JOINED);
		expect(leaveSlot(db, over.id, mira.id, NOW)).toEqual(NOT_JOINED);
		expect(leaveSlot(db, 'no-such-slot', mira.id, NOW)).toEqual(NOT_JOINED);
		// Her rows are still there: it is the answer that is held back, not the seat that went.
		expect(joinerIds(db, cancelled.id)).toEqual([mira.id]);
		expect(joinerIds(db, over.id)).toEqual([mira.id]);
	});
});
