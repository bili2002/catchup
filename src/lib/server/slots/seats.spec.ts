import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { slots } from '#lib/server/db/schema.ts';
import {
	forgetUnjoinedOpenings,
	GROUP_MAX_PEOPLE,
	hasFreeSeat,
	joinersOf,
	peopleOnCall,
	seatJoiner,
	unseatJoiner,
	vacateClaim
} from '#lib/server/slots/seats.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const HOUR = 60 * 60 * 1000;

// Seats know nothing of friendships: who may sit is group.ts's business.
function people(db: Db) {
	const [ana, bob, mira, niko, teo] = ['Ana', 'Bob', 'Mira', 'Niko', 'Teo'].map((displayName) =>
		insertUser(db, { displayName }, NOW)
	);
	return { ana, bob, mira, niko, teo };
}

function stored(db: Db, id: string) {
	return db.select().from(slots).where(eq(slots.id, id)).get()!;
}

/** `vacateClaim` as its callers run it: inside a write transaction. */
function vacate(db: Db, slotId: string, now: number) {
	return db.transaction((tx) => vacateClaim(tx, slotId, now), { behavior: 'immediate' });
}

describe('peopleOnCall', () => {
	it('is six people at most: a seat is free until four have joined the two', () => {
		expect(GROUP_MAX_PEOPLE).toBe(6);
		expect([0, 3, 4, 5].map(hasFreeSeat)).toEqual([true, true, false, false]);
	});

	it('lists the owner, the claimer and the joiners in the order they joined, each since they came on', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		db.update(slots)
			.set({ status: 'claimed', claimedBy: bob.id, claimedAt: NOW + 10, openedAt: NOW + 20 })
			.where(eq(slots.id, slot.id))
			.run();
		seatJoiner(db, slot.id, teo.id, NOW + 30);
		seatJoiner(db, slot.id, mira.id, NOW + 40);

		expect(peopleOnCall(db, slot.id)).toEqual([
			{ userId: ana.id, role: 'owner', since: NOW },
			{ userId: bob.id, role: 'claimer', since: NOW + 10 },
			{ userId: teo.id, role: 'joiner', since: NOW + 30 },
			{ userId: mira.id, role: 'joiner', since: NOW + 40 }
		]);
	});

	it('orders joiners who joined in the same millisecond by id', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, teo } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);
		for (const joiner of [teo, mira, niko]) seatJoiner(db, slot.id, joiner.id, NOW + 5);

		const joiners = peopleOnCall(db, slot.id).slice(2);

		expect(joiners.map((seat) => seat.userId)).toEqual([teo.id, mira.id, niko.id].sort());
		expect(joinersOf(db, slot.id).map((joiner) => joiner.userId)).toEqual(
			joiners.map((seat) => seat.userId)
		);
	});

	it('is just the two of them for a claimed slot nobody joined', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);

		expect(peopleOnCall(db, slot.id).map((seat) => seat.role)).toEqual(['owner', 'claimer']);
	});

	it('is empty when there is no call: an open slot, a cancelled one, a made-up id', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const open = insertSlot(db, ana.id, {}, NOW);
		const cancelled = insertSlot(
			db,
			ana.id,
			{ status: 'cancelled', claimedBy: bob.id, joiners: [mira.id] },
			NOW
		);

		expect(peopleOnCall(db, open.id)).toEqual([]);
		expect(peopleOnCall(db, cancelled.id)).toEqual([]);
		expect(peopleOnCall(db, 'no-such-slot')).toEqual([]);
	});

	it('does not know about the end: a claimed slot that is over still lists its people', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const over = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR, claimedBy: bob.id, joiners: [mira.id] },
			NOW - 3 * HOUR
		);

		expect(peopleOnCall(db, over.id).map((seat) => seat.userId)).toEqual([ana.id, bob.id, mira.id]);
	});
});

describe('joinersOf', () => {
	it('gives the joiner rows with names, also on a cancelled slot, and never the owner or claimer', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const cancelled = insertSlot(
			db,
			ana.id,
			{ status: 'cancelled', claimedBy: bob.id, joiners: [teo.id, mira.id] },
			NOW
		);
		const nobody = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);

		expect(joinersOf(db, cancelled.id)).toEqual([
			{ userId: teo.id, name: 'Teo', joinedAt: NOW },
			{ userId: mira.id, name: 'Mira', joinedAt: NOW + 1 }
		]);
		expect(joinersOf(db, nobody.id)).toEqual([]);
		expect(joinersOf(db, 'no-such-slot')).toEqual([]);
	});
});

describe('unseatJoiner', () => {
	it('takes one person’s row off one slot and says whether there was one', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const one = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id, teo.id] }, NOW);
		const other = insertSlot(db, bob.id, { claimedBy: ana.id, joiners: [mira.id] }, NOW);

		expect(unseatJoiner(db, one.id, mira.id)).toBe(true);
		expect(unseatJoiner(db, one.id, mira.id)).toBe(false);
		expect(unseatJoiner(db, one.id, bob.id)).toBe(false);

		expect(joinersOf(db, one.id).map((joiner) => joiner.userId)).toEqual([teo.id]);
		expect(joinersOf(db, other.id).map((joiner) => joiner.userId)).toEqual([mira.id]);
	});
});

describe('vacateClaim', () => {
	it('puts the earliest joiner in the claimer’s place, from the moment they joined', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [teo.id, mira.id] }, NOW);

		expect(vacate(db, slot.id, NOW + 50)).toEqual({ promotedId: teo.id });

		// Still claimed and still opened; nothing says anyone left.
		expect(stored(db, slot.id)).toEqual({ ...slot, claimedBy: teo.id, claimedAt: NOW });
		expect(peopleOnCall(db, slot.id)).toEqual([
			{ userId: ana.id, role: 'owner', since: NOW },
			{ userId: teo.id, role: 'claimer', since: NOW },
			{ userId: mira.id, role: 'joiner', since: NOW + 1 }
		]);
	});

	it('breaks a tie between joiners of the same millisecond by id', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);
		seatJoiner(db, slot.id, mira.id, NOW + 5);
		seatJoiner(db, slot.id, teo.id, NOW + 5);
		const [first, second] = [mira.id, teo.id].sort();

		expect(vacate(db, slot.id, NOW + 50)).toEqual({ promotedId: first });
		expect(vacate(db, slot.id, NOW + 60)).toEqual({ promotedId: second });
		expect(stored(db, slot.id)).toMatchObject({ claimedBy: second, claimedAt: NOW + 5 });
		expect(joinersOf(db, slot.id)).toEqual([]);
	});

	it('reopens a slot nobody joined, and it is no longer opened to anyone', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);

		expect(vacate(db, slot.id, NOW + 50)).toEqual({ promotedId: null });

		expect(stored(db, slot.id)).toEqual({
			...slot,
			status: 'open',
			claimedBy: null,
			claimedAt: null,
			openedAt: null
		});
	});

	it('leaves alone a slot that is open, cancelled, over or not there', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const untouched = [
			insertSlot(db, ana.id, {}, NOW),
			insertSlot(db, ana.id, { status: 'cancelled', claimedBy: bob.id, joiners: [mira.id] }, NOW),
			insertSlot(
				db,
				ana.id,
				{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id, joiners: [mira.id] },
				NOW - HOUR
			)
		];

		for (const slot of untouched) {
			const before = joinersOf(db, slot.id);
			expect(vacate(db, slot.id, NOW)).toEqual({ promotedId: null });
			expect(stored(db, slot.id)).toEqual(slot);
			expect(joinersOf(db, slot.id)).toEqual(before);
		}
		expect(vacate(db, 'no-such-slot', NOW)).toEqual({ promotedId: null });
	});
});

describe('forgetUnjoinedOpenings', () => {
	it('clears `opened_at` on slots that are over and that nobody joined, and on nothing else', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const past = { startsAt: NOW - 2 * HOUR, endsAt: NOW };
		const overAndUnjoined = insertSlot(
			db,
			ana.id,
			{ ...past, claimedBy: bob.id, openedAt: NOW - HOUR },
			NOW - 2 * HOUR
		);
		const untouched = [
			// Over, and joined: the joiner's row says it was opened anyway.
			insertSlot(db, ana.id, { ...past, claimedBy: bob.id, joiners: [mira.id] }, NOW - 2 * HOUR),
			// Still on, opened, nobody yet: somebody may join in the next millisecond.
			insertSlot(
				db,
				ana.id,
				{ startsAt: NOW - HOUR, endsAt: NOW + 1, claimedBy: bob.id, openedAt: NOW - HOUR },
				NOW - HOUR
			),
			insertSlot(db, ana.id, { ...past, claimedBy: bob.id }, NOW - 2 * HOUR)
		];

		db.transaction((tx) => forgetUnjoinedOpenings(tx, NOW));

		expect(stored(db, overAndUnjoined.id)).toEqual({ ...overAndUnjoined, openedAt: null });
		for (const slot of untouched) expect(stored(db, slot.id)).toEqual(slot);
		expect(joinersOf(db, untouched[0].id).map((joiner) => joiner.userId)).toEqual([mira.id]);
	});
});
