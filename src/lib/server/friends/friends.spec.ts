import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { friendships, slots } from '#lib/server/db/schema.ts';
import {
	addFriendship,
	areFriends,
	listFriends,
	removeFriendship
} from '#lib/server/friends/index.ts';
import { joinersOf } from '#lib/server/slots/seats.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const HOUR = 60 * 60 * 1000;

function people(db: Db) {
	return {
		ana: insertUser(db, { displayName: 'Ana', tz: 'Europe/Sofia', phone: '+15550100' }, NOW),
		bob: insertUser(db, { displayName: 'bob', reachNote: 'evenings' }, NOW),
		mira: insertUser(db, { displayName: 'Mira' }, NOW)
	};
}

function slot(db: Db, id: string) {
	return db.select().from(slots).where(eq(slots.id, id)).get()!;
}

function joinerIds(db: Db, slotId: string) {
	return joinersOf(db, slotId).map((joiner) => joiner.userId);
}

describe('addFriendship and areFriends', () => {
	it('connects two people in both directions, whichever way round they are given', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);

		expect(areFriends(db, ana.id, bob.id)).toBe(false);
		expect(addFriendship(db, ana.id, bob.id, NOW)).toBe(true);
		expect(addFriendship(db, mira.id, ana.id, NOW)).toBe(true);

		expect(areFriends(db, ana.id, bob.id)).toBe(true);
		expect(areFriends(db, bob.id, ana.id)).toBe(true);
		expect(areFriends(db, ana.id, mira.id)).toBe(true);
		expect(areFriends(db, bob.id, mira.id)).toBe(false);
	});

	it('is idempotent: a second call changes nothing and keeps the first date', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		addFriendship(db, ana.id, bob.id, NOW);

		expect(addFriendship(db, ana.id, bob.id, NOW + 5)).toBe(false);
		expect(addFriendship(db, bob.id, ana.id, NOW + 5)).toBe(false);
		const rows = db.select().from(friendships).all();
		expect(rows).toHaveLength(1);
		expect(rows[0].createdAt).toBe(NOW);
		expect(rows[0].userA < rows[0].userB).toBe(true);
	});

	it('never connects a person with themselves', () => {
		const db = createTestDb();
		const { ana } = people(db);
		expect(addFriendship(db, ana.id, ana.id, NOW)).toBe(false);
		expect(areFriends(db, ana.id, ana.id)).toBe(false);
		expect(db.select().from(friendships).all()).toHaveLength(0);
	});

	it('fails with the database error for a person who does not exist', () => {
		const db = createTestDb();
		const { ana } = people(db);
		expect(() => addFriendship(db, ana.id, 'nobody', NOW)).toThrow(/FOREIGN KEY/);
	});
});

describe('listFriends', () => {
	it("lists a person's own friends by name, without contact details", () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const niko = insertUser(db, { displayName: 'Niko' }, NOW);
		addFriendship(db, mira.id, ana.id, NOW);
		addFriendship(db, ana.id, bob.id, NOW + 1);
		addFriendship(db, bob.id, niko.id, NOW + 2);

		expect(listFriends(db, ana.id)).toEqual([
			{ id: bob.id, displayName: 'bob', username: null, tz: null, since: NOW + 1 },
			{ id: mira.id, displayName: 'Mira', username: null, tz: null, since: NOW }
		]);
		expect(listFriends(db, mira.id)).toEqual([
			{ id: ana.id, displayName: 'Ana', username: null, tz: 'Europe/Sofia', since: NOW }
		]);
		expect(listFriends(db, niko.id).map((friend) => friend.displayName)).toEqual(['bob']);
		expect(listFriends(db, insertUser(db, { displayName: 'Teo' }, NOW).id)).toEqual([]);
	});
});

describe('listFriends usernames', () => {
	it("carries each friend's username, null for one who has none, and nobody else's", () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob', username: 'bob.b' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);
		insertUser(db, { displayName: 'Niko', username: 'niko.n' }, NOW);
		addFriendship(db, ana.id, bob.id, NOW);
		addFriendship(db, ana.id, mira.id, NOW);

		// A friend may see it, to tell you yours when you forget. A stranger's is not listed.
		expect(
			listFriends(db, ana.id).map(({ displayName, username }) => [displayName, username])
		).toEqual([
			['Bob', 'bob.b'],
			['Mira', null]
		]);
		expect(JSON.stringify(listFriends(db, ana.id))).not.toContain('niko.n');
	});
});

describe('listFriends order', () => {
	it('is alphabetical for accented and non-Latin names too', () => {
		const db = createTestDb();
		const teo = insertUser(db, { displayName: 'Teo' }, NOW);
		for (const name of ['Нико', 'mira', 'ана', 'Ána', 'Bob', 'Мира', 'Émira', 'ana']) {
			addFriendship(db, teo.id, insertUser(db, { displayName: name }, NOW).id, NOW);
		}

		const names = listFriends(db, teo.id).map((friend) => friend.displayName);
		// 'ana' and 'Ána' differ only by case and accent, so either may come first.
		expect(names.slice(0, 2).sort()).toEqual(['ana', 'Ána'].sort());
		expect(names.slice(2)).toEqual(['Bob', 'Émira', 'mira', 'ана', 'Мира', 'Нико']);
	});
});

describe('removeFriendship', () => {
	it('disconnects the pair and only that pair', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		addFriendship(db, ana.id, bob.id, NOW);
		addFriendship(db, ana.id, mira.id, NOW);

		expect(removeFriendship(db, bob.id, ana.id, NOW)).toBe(true);
		expect(removeFriendship(db, bob.id, ana.id, NOW)).toBe(false);
		expect(areFriends(db, ana.id, bob.id)).toBe(false);
		expect(areFriends(db, ana.id, mira.id)).toBe(true);
	});

	it('reopens live claimed slots between the two, in both directions', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		addFriendship(db, ana.id, bob.id, NOW);
		const anas = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		const bobs = insertSlot(db, bob.id, { claimedBy: ana.id }, NOW);
		const underway = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW + 1, claimedBy: bob.id },
			NOW
		);

		removeFriendship(db, ana.id, bob.id, NOW);

		for (const id of [anas.id, bobs.id, underway.id]) {
			expect(slot(db, id)).toMatchObject({
				status: 'open',
				claimedBy: null,
				claimedAt: null,
				releasedBy: null
			});
		}
	});

	it('leaves ended, cancelled and other people’s slots as they were', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		addFriendship(db, ana.id, bob.id, NOW);
		addFriendship(db, ana.id, mira.id, NOW);
		addFriendship(db, bob.id, mira.id, NOW);
		const untouched = [
			insertSlot(db, ana.id, { startsAt: NOW - 2 * HOUR, endsAt: NOW, claimedBy: bob.id }, NOW),
			insertSlot(db, ana.id, { status: 'cancelled', claimedBy: bob.id }, NOW),
			insertSlot(db, ana.id, { claimedBy: mira.id }, NOW),
			insertSlot(db, mira.id, { claimedBy: bob.id }, NOW),
			insertSlot(db, bob.id, {}, NOW)
		];

		removeFriendship(db, ana.id, bob.id, NOW);

		for (const before of untouched) expect(slot(db, before.id)).toEqual(before);
	});

	it('takes a joiner who stops being the owner’s friend off that owner’s live catch-ups, in both directions', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		addFriendship(db, ana.id, bob.id, NOW);
		addFriendship(db, ana.id, mira.id, NOW);
		addFriendship(db, bob.id, mira.id, NOW);
		const anas = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id] }, NOW);
		const miras = insertSlot(db, mira.id, { claimedBy: bob.id, joiners: [ana.id] }, NOW);
		// Bob is still a friend of both: his own catch-up keeps Mira and Ana.
		const bobs = insertSlot(db, bob.id, { claimedBy: ana.id, joiners: [mira.id] }, NOW);
		const bobsOther = insertSlot(db, bob.id, { claimedBy: mira.id, joiners: [ana.id] }, NOW);

		removeFriendship(db, mira.id, ana.id, NOW + 5);

		expect(joinerIds(db, anas.id)).toEqual([]);
		expect(joinerIds(db, miras.id)).toEqual([]);
		expect(joinerIds(db, bobs.id)).toEqual([mira.id]);
		expect(joinerIds(db, bobsOther.id)).toEqual([ana.id]);
		// The catch-ups themselves go on as they were: still claimed, still opened.
		for (const before of [anas, miras, bobs, bobsOther]) {
			expect(slot(db, before.id)).toEqual(before);
		}
	});

	it('leaves a joiner on catch-ups that are cancelled or over', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		addFriendship(db, ana.id, bob.id, NOW);
		addFriendship(db, ana.id, mira.id, NOW);
		const untouched = [
			insertSlot(db, ana.id, { status: 'cancelled', claimedBy: bob.id, joiners: [mira.id] }, NOW),
			insertSlot(
				db,
				ana.id,
				{ startsAt: NOW - 2 * HOUR, endsAt: NOW, claimedBy: bob.id, joiners: [mira.id] },
				NOW - 2 * HOUR
			)
		];

		removeFriendship(db, ana.id, mira.id, NOW);

		for (const before of untouched) {
			expect(slot(db, before.id)).toEqual(before);
			expect(joinerIds(db, before.id)).toEqual([mira.id]);
		}
	});

	it('puts the earliest joiner in the place of a claimer who stops being the owner’s friend', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const teo = insertUser(db, { displayName: 'Teo' }, NOW);
		for (const friend of [bob, mira, teo]) addFriendship(db, ana.id, friend.id, NOW);
		const anas = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [teo.id, mira.id] }, NOW);
		// The other way round: Bob's slot, claimed by Ana, joined by Mira.
		addFriendship(db, bob.id, mira.id, NOW);
		const bobs = insertSlot(db, bob.id, { claimedBy: ana.id, joiners: [mira.id] }, NOW);

		removeFriendship(db, bob.id, ana.id, NOW + 5);

		// Still claimed and opened, from the moment the joiner had joined; nobody "gave it back".
		expect(slot(db, anas.id)).toEqual({ ...anas, claimedBy: teo.id, claimedAt: NOW });
		expect(joinerIds(db, anas.id)).toEqual([mira.id]);
		expect(slot(db, bobs.id)).toEqual({ ...bobs, claimedBy: mira.id, claimedAt: NOW });
		expect(joinerIds(db, bobs.id)).toEqual([]);
	});

	it('reopens an opened catch-up nobody joined, and it is no longer opened', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		addFriendship(db, ana.id, bob.id, NOW);
		const anas = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);

		removeFriendship(db, ana.id, bob.id, NOW + 5);

		expect(slot(db, anas.id)).toEqual({
			...anas,
			status: 'open',
			claimedBy: null,
			claimedAt: null,
			openedAt: null
		});
	});

	it('keeps a joiner who stops being the claimer’s friend: only the owner’s friendship holds a seat', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		addFriendship(db, ana.id, bob.id, NOW);
		addFriendship(db, ana.id, mira.id, NOW);
		addFriendship(db, bob.id, mira.id, NOW);
		const anas = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id] }, NOW);

		removeFriendship(db, mira.id, bob.id, NOW + 5);

		expect(slot(db, anas.id)).toEqual(anas);
		expect(joinerIds(db, anas.id)).toEqual([mira.id]);
	});
});
