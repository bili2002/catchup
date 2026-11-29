import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { slots } from '#lib/server/db/schema.ts';
import { addFriendship, removeFriendship } from '#lib/server/friends/index.ts';
import {
	cancelSlot,
	claimSlot,
	createSlot,
	releaseSlot,
	SLOT_MAX_AHEAD_MS,
	SLOT_MAX_MS,
	SLOT_MIN_MS,
	SLOT_NOTE_MAX_LENGTH
} from '#lib/server/slots/index.ts';
import { joinersOf } from '#lib/server/slots/seats.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Ana is friends with Bob and Mira; Niko knows nobody. */
function people(db: Db) {
	const ana = insertUser(db, { displayName: 'Ana' }, NOW);
	const bob = insertUser(db, { displayName: 'Bob' }, NOW);
	const mira = insertUser(db, { displayName: 'Mira' }, NOW);
	const niko = insertUser(db, { displayName: 'Niko' }, NOW);
	addFriendship(db, ana.id, bob.id, NOW);
	addFriendship(db, ana.id, mira.id, NOW);
	return { ana, bob, mira, niko };
}

function stored(db: Db, id: string) {
	return db.select().from(slots).where(eq(slots.id, id)).get()!;
}

function code(result: { ok: boolean; error?: { code: string } }) {
	return result.ok ? 'ok' : result.error?.code;
}

describe('createSlot', () => {
	it('stores an open slot with a trimmed note', () => {
		const db = createTestDb();
		const { ana } = people(db);

		const result = createSlot(
			db,
			ana.id,
			{ startsAt: NOW + HOUR, endsAt: NOW + 2 * HOUR, note: '  walking the dog  ' },
			NOW
		);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value).toEqual({
			id: result.value.id,
			ownerId: ana.id,
			startsAt: NOW + HOUR,
			endsAt: NOW + 2 * HOUR,
			note: 'walking the dog',
			status: 'open',
			claimedBy: null,
			claimedAt: null,
			releasedBy: null,
			cancelledAt: null,
			createdAt: NOW,
			openedAt: null,
			audience: 'all'
		});
		expect(stored(db, result.value.id)).toEqual(result.value);
	});

	it('stores no note for a missing, null or blank one', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const notes = [undefined, null, '   '];

		notes.forEach((note, i) => {
			const startsAt = NOW + (i + 1) * 2 * HOUR;
			const result = createSlot(db, ana.id, { startsAt, endsAt: startsAt + HOUR, note }, NOW);
			expect(result.ok && result.value.note).toBe(null);
		});
	});

	it('accepts a window that began a moment ago, as "free now" does', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const result = createSlot(db, ana.id, { startsAt: NOW - 5000, endsAt: NOW + 30 * MINUTE }, NOW);
		expect(code(result)).toBe('ok');
	});

	it.each([
		['invalid_time', { startsAt: Number.NaN, endsAt: NOW + HOUR }],
		['invalid_time', { startsAt: NOW + 0.5, endsAt: NOW + HOUR }],
		['invalid_time', { startsAt: NOW, endsAt: Number.POSITIVE_INFINITY }],
		['end_before_start', { startsAt: NOW + HOUR, endsAt: NOW + HOUR }],
		['end_before_start', { startsAt: NOW + 2 * HOUR, endsAt: NOW + HOUR }],
		['too_short', { startsAt: NOW + HOUR, endsAt: NOW + HOUR + SLOT_MIN_MS - 1 }],
		['too_long', { startsAt: NOW + HOUR, endsAt: NOW + HOUR + SLOT_MAX_MS + 1 }],
		['already_ended', { startsAt: NOW - HOUR, endsAt: NOW }],
		['already_ended', { startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR }],
		['too_little_left', { startsAt: NOW - 30 * MINUTE, endsAt: NOW + 1 }],
		['too_little_left', { startsAt: NOW - 30 * MINUTE, endsAt: NOW + SLOT_MIN_MS - 1 }],
		[
			'too_far_ahead',
			{ startsAt: NOW + SLOT_MAX_AHEAD_MS + 1, endsAt: NOW + SLOT_MAX_AHEAD_MS + HOUR }
		],
		[
			'note_too_long',
			{ startsAt: NOW + HOUR, endsAt: NOW + 2 * HOUR, note: 'x'.repeat(SLOT_NOTE_MAX_LENGTH + 1) }
		]
	])('refuses with %s and stores nothing', (expected, input) => {
		const db = createTestDb();
		const { ana } = people(db);

		const result = createSlot(db, ana.id, input, NOW);

		expect(code(result)).toBe(expected);
		expect(!result.ok && result.error.message).toBeTruthy();
		expect(db.select().from(slots).all()).toHaveLength(0);
	});

	it.each([
		['exactly 10 minutes', { startsAt: NOW + HOUR, endsAt: NOW + HOUR + SLOT_MIN_MS }],
		['exactly 6 hours', { startsAt: NOW + HOUR, endsAt: NOW + HOUR + SLOT_MAX_MS }],
		[
			'starting exactly 7 days ahead',
			{ startsAt: NOW + SLOT_MAX_AHEAD_MS, endsAt: NOW + SLOT_MAX_AHEAD_MS + HOUR }
		],
		[
			'under way with exactly 10 minutes left',
			{ startsAt: NOW - 30 * MINUTE, endsAt: NOW + SLOT_MIN_MS }
		],
		[
			'a note of exactly 80 characters, emoji counted as one each',
			{ startsAt: NOW + HOUR, endsAt: NOW + 2 * HOUR, note: '🙂'.repeat(SLOT_NOTE_MAX_LENGTH) }
		]
	])('accepts the limit: %s', (_label, input) => {
		const db = createTestDb();
		const { ana } = people(db);
		expect(code(createSlot(db, ana.id, input, NOW))).toBe('ok');
	});

	it('says how much time a window needs to have left', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const result = createSlot(db, ana.id, { startsAt: NOW - HOUR, endsAt: NOW + 5 * MINUTE }, NOW);
		expect(result).toEqual({
			ok: false,
			error: { code: 'too_little_left', message: 'There are less than 10 minutes left of that' }
		});
	});

	it('refuses a window that overlaps one of my open or claimed slots, naming the clash', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const claimed = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW + 4 * HOUR, endsAt: NOW + 5 * HOUR, claimedBy: bob.id },
			NOW
		);
		const open = insertSlot(db, ana.id, { startsAt: NOW + HOUR, endsAt: NOW + 2 * HOUR }, NOW);

		const overOpen = createSlot(
			db,
			ana.id,
			{ startsAt: NOW + 90 * MINUTE, endsAt: NOW + 150 * MINUTE },
			NOW
		);
		const overClaimed = createSlot(
			db,
			ana.id,
			{ startsAt: NOW + 3 * HOUR + 30 * MINUTE, endsAt: NOW + 4 * HOUR + 1 },
			NOW
		);

		expect(overOpen).toEqual({
			ok: false,
			error: {
				code: 'overlap',
				message: 'You already have a slot at that time',
				clash: { id: open.id, startsAt: open.startsAt, endsAt: open.endsAt }
			}
		});
		expect(!overClaimed.ok && overClaimed.error).toMatchObject({
			code: 'overlap',
			clash: { id: claimed.id, startsAt: claimed.startsAt, endsAt: claimed.endsAt }
		});
		expect(db.select().from(slots).all()).toHaveLength(2);
	});

	it('names the clash that starts first when a window overlaps several', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		// The one that starts first is stored last and ends last, so it is first only by its start.
		// (Two of Ana's slots overlapping each other is a state only a fixture can make.)
		insertSlot(db, ana.id, { startsAt: NOW + 2 * HOUR, endsAt: NOW + 3 * HOUR }, NOW);
		const first = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW + HOUR, endsAt: NOW + 5 * HOUR, claimedBy: bob.id },
			NOW
		);

		const result = createSlot(db, ana.id, { startsAt: NOW, endsAt: NOW + 4 * HOUR }, NOW);

		expect(!result.ok && result.error).toMatchObject({
			code: 'overlap',
			clash: { id: first.id, startsAt: first.startsAt, endsAt: first.endsAt }
		});
	});

	it('lets windows touch end to start', () => {
		const db = createTestDb();
		const { ana } = people(db);
		insertSlot(db, ana.id, { startsAt: NOW + 2 * HOUR, endsAt: NOW + 3 * HOUR }, NOW);

		const before = createSlot(db, ana.id, { startsAt: NOW + HOUR, endsAt: NOW + 2 * HOUR }, NOW);
		const after = createSlot(db, ana.id, { startsAt: NOW + 3 * HOUR, endsAt: NOW + 4 * HOUR }, NOW);

		expect([code(before), code(after)]).toEqual(['ok', 'ok']);
	});

	it('is not blocked by cancelled slots, slots that are over, or other people’s slots', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const window = { startsAt: NOW - 30 * MINUTE, endsAt: NOW + 30 * MINUTE };
		insertSlot(db, ana.id, { ...window, status: 'cancelled' }, NOW);
		insertSlot(db, ana.id, { ...window, status: 'cancelled', claimedBy: bob.id }, NOW);
		// Ended, unclaimed and claimed: they overlap the window but are over.
		insertSlot(db, ana.id, { startsAt: NOW - HOUR, endsAt: NOW }, NOW);
		insertSlot(db, ana.id, { startsAt: NOW - HOUR, endsAt: NOW - 1, claimedBy: bob.id }, NOW);
		insertSlot(db, bob.id, window, NOW);

		expect(code(createSlot(db, ana.id, window, NOW))).toBe('ok');
	});
});

describe('cancelSlot', () => {
	it('cancels an open slot: no previous claimer', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);

		expect(cancelSlot(db, slot.id, ana.id, NOW + 5)).toEqual({
			ok: true,
			value: { previousClaimerId: null, joinerIds: [] }
		});
		expect(stored(db, slot.id)).toEqual({ ...slot, status: 'cancelled', cancelledAt: NOW + 5 });
	});

	it('cancels a claimed slot, keeps the claimer on the row and returns them', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);

		expect(cancelSlot(db, slot.id, ana.id, NOW + 5)).toEqual({
			ok: true,
			value: { previousClaimerId: bob.id, joinerIds: [] }
		});
		expect(stored(db, slot.id)).toEqual({ ...slot, status: 'cancelled', cancelledAt: NOW + 5 });
	});

	it('returns the joiners too, in the order they joined, and keeps their rows on the slot', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko } = people(db);
		addFriendship(db, ana.id, niko.id, NOW);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [niko.id, mira.id] }, NOW);

		expect(cancelSlot(db, slot.id, ana.id, NOW + 5)).toEqual({
			ok: true,
			value: { previousClaimerId: bob.id, joinerIds: [niko.id, mira.id] }
		});
		expect(stored(db, slot.id)).toEqual({ ...slot, status: 'cancelled', cancelledAt: NOW + 5 });
		// That is how the joiners still see it, as cancelled, until it would have ended.
		expect(joinersOf(db, slot.id).map((joiner) => joiner.userId)).toEqual([niko.id, mira.id]);
	});

	it('works the same inside a caller’s own write transaction, as the slot page calls it', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id] }, NOW);

		const cancelled = db.transaction(() => cancelSlot(db, slot.id, ana.id, NOW + 5), {
			behavior: 'immediate'
		});

		expect(cancelled).toEqual({
			ok: true,
			value: { previousClaimerId: bob.id, joinerIds: [mira.id] }
		});
		expect(stored(db, slot.id).status).toBe('cancelled');
	});

	it('cancels a slot that is under way', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const slot = insertSlot(db, ana.id, { startsAt: NOW - HOUR, endsAt: NOW + 1 }, NOW);
		expect(code(cancelSlot(db, slot.id, ana.id, NOW))).toBe('ok');
	});

	it('is for the owner only: anyone else, friend or not, gets not_found, as for a made-up id', () => {
		const db = createTestDb();
		const { ana, bob, niko } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);

		const answers = [
			cancelSlot(db, slot.id, bob.id, NOW),
			cancelSlot(db, slot.id, niko.id, NOW),
			cancelSlot(db, 'no-such-slot', ana.id, NOW)
		];

		for (const answer of answers) {
			expect(answer).toEqual({
				ok: false,
				error: { code: 'not_found', message: "That one's gone" }
			});
		}
		expect(stored(db, slot.id)).toEqual(slot);
	});

	it('refuses a second cancel and a cancel after the end', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const twice = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		const over = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id },
			NOW
		);
		cancelSlot(db, twice.id, ana.id, NOW);

		expect(code(cancelSlot(db, twice.id, ana.id, NOW + 1))).toBe('already_cancelled');
		expect(stored(db, twice.id).cancelledAt).toBe(NOW);
		expect(code(cancelSlot(db, over.id, ana.id, NOW))).toBe('ended');
		expect(stored(db, over.id)).toEqual(over);
	});
});

describe('claimSlot', () => {
	it('gives an open slot to a friend of the owner', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);

		expect(claimSlot(db, slot.id, bob.id, NOW + 5)).toEqual({ ok: true, value: undefined });
		expect(stored(db, slot.id)).toEqual({
			...slot,
			status: 'claimed',
			claimedBy: bob.id,
			claimedAt: NOW + 5
		});
	});

	it('has exactly one winner when two friends claim back to back', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);

		const first = claimSlot(db, slot.id, bob.id, NOW + 1);
		const second = claimSlot(db, slot.id, mira.id, NOW + 2);

		expect(first.ok).toBe(true);
		expect(second).toEqual({
			ok: false,
			error: { code: 'already_claimed', message: 'Someone got there a moment before you' }
		});
		expect(stored(db, slot.id)).toMatchObject({ claimedBy: bob.id, claimedAt: NOW + 1 });
	});

	it('tells the winner who taps twice that it is already theirs, and changes nothing', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		claimSlot(db, slot.id, bob.id, NOW + 1);

		expect(code(claimSlot(db, slot.id, bob.id, NOW + 2))).toBe('already_yours');
		expect(stored(db, slot.id).claimedAt).toBe(NOW + 1);
	});

	it('answers not_visible to a non-friend whatever the state of the slot, as for a made-up id', () => {
		const db = createTestDb();
		const { ana, bob, niko } = people(db);
		const candidates = [
			insertSlot(db, ana.id, {}, NOW),
			insertSlot(db, ana.id, { claimedBy: bob.id }, NOW),
			insertSlot(db, ana.id, { status: 'cancelled' }, NOW),
			insertSlot(db, ana.id, { startsAt: NOW - HOUR, endsAt: NOW }, NOW)
		];
		const madeUp = claimSlot(db, 'no-such-slot', niko.id, NOW);
		expect(code(madeUp)).toBe('not_visible');

		for (const slot of candidates) {
			expect(claimSlot(db, slot.id, niko.id, NOW)).toEqual(madeUp);
			expect(stored(db, slot.id)).toEqual(slot);
		}
	});

	it('treats a friend of a friend as a stranger', () => {
		const db = createTestDb();
		// Bob and Mira each know Ana, and not each other.
		const { bob, mira } = people(db);
		const slot = insertSlot(db, mira.id, {}, NOW);

		expect(code(claimSlot(db, slot.id, bob.id, NOW))).toBe('not_visible');
		expect(stored(db, slot.id)).toEqual(slot);
	});

	it('refuses the owner, a slot that is over and a cancelled slot', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const own = insertSlot(db, ana.id, {}, NOW);
		const over = insertSlot(db, ana.id, { startsAt: NOW - HOUR, endsAt: NOW }, NOW);
		const overAndTaken = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id },
			NOW
		);
		const cancelled = insertSlot(db, ana.id, { status: 'cancelled' }, NOW);

		expect(code(claimSlot(db, own.id, ana.id, NOW))).toBe('own_slot');
		expect(code(claimSlot(db, over.id, bob.id, NOW))).toBe('ended');
		expect(code(claimSlot(db, overAndTaken.id, bob.id, NOW))).toBe('ended');
		expect(code(claimSlot(db, cancelled.id, bob.id, NOW))).toBe('not_visible');
		for (const slot of [own, over, overAndTaken, cancelled]) {
			expect(stored(db, slot.id)).toEqual(slot);
		}
	});

	it('can be claimed until the last millisecond', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { startsAt: NOW - HOUR, endsAt: NOW + 1 }, NOW);
		expect(code(claimSlot(db, slot.id, bob.id, NOW))).toBe('ok');
	});

	it('stops working the moment the two are no longer friends', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		removeFriendship(db, ana.id, bob.id, NOW);

		expect(code(claimSlot(db, slot.id, bob.id, NOW))).toBe('not_visible');
		expect(stored(db, slot.id)).toEqual(slot);
	});
});

describe('releaseSlot', () => {
	it('reopens the slot and records who gave it back', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);

		expect(releaseSlot(db, slot.id, bob.id, NOW + 5)).toEqual({
			ok: true,
			value: { promotedId: null }
		});
		expect(stored(db, slot.id)).toEqual({
			...slot,
			status: 'open',
			claimedBy: null,
			claimedAt: null,
			releasedBy: bob.id
		});
	});

	it('with joiners, puts the earliest in the claimer’s place instead of reopening', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko } = people(db);
		addFriendship(db, ana.id, niko.id, NOW);
		// Niko joined first. He is no friend of Mira's, who stays on all the same.
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [niko.id, mira.id] }, NOW);

		expect(releaseSlot(db, slot.id, bob.id, NOW + 50)).toEqual({
			ok: true,
			value: { promotedId: niko.id }
		});

		// Claimed since the moment Niko joined, still opened, and nobody named as having left.
		expect(stored(db, slot.id)).toEqual({ ...slot, claimedBy: niko.id, claimedAt: NOW });
		expect(stored(db, slot.id)).toMatchObject({ status: 'claimed', releasedBy: null });
		expect(joinersOf(db, slot.id)).toEqual([{ userId: mira.id, name: 'Mira', joinedAt: NOW + 1 }]);
	});

	it('promotes one joiner after another, then reopens when the last person gives it back', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko } = people(db);
		addFriendship(db, ana.id, niko.id, NOW);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id, niko.id] }, NOW);

		expect(releaseSlot(db, slot.id, bob.id, NOW + 1)).toMatchObject({
			value: { promotedId: mira.id }
		});
		// Bob's claim is gone: a second tap finds nothing of his to give back.
		expect(code(releaseSlot(db, slot.id, bob.id, NOW + 2))).toBe('not_found');
		expect(releaseSlot(db, slot.id, mira.id, NOW + 3)).toMatchObject({
			value: { promotedId: niko.id }
		});
		expect(releaseSlot(db, slot.id, niko.id, NOW + 4)).toEqual({
			ok: true,
			value: { promotedId: null }
		});

		// A slot back in `open` has no joiners and is not opened.
		expect(stored(db, slot.id)).toEqual({
			...slot,
			status: 'open',
			claimedBy: null,
			claimedAt: null,
			releasedBy: niko.id,
			openedAt: null
		});
		expect(joinersOf(db, slot.id)).toEqual([]);
	});

	it('closes an opened slot nobody joined when it is given back, so the next claim starts as a call for two', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);

		expect(releaseSlot(db, slot.id, bob.id, NOW + 1)).toEqual({
			ok: true,
			value: { promotedId: null }
		});
		expect(stored(db, slot.id)).toMatchObject({ status: 'open', openedAt: null });

		claimSlot(db, slot.id, mira.id, NOW + 2);
		expect(stored(db, slot.id)).toMatchObject({
			status: 'claimed',
			claimedBy: mira.id,
			openedAt: null
		});
	});

	it('lets another friend claim after a release, which clears who gave it back', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		claimSlot(db, slot.id, bob.id, NOW + 1);
		releaseSlot(db, slot.id, bob.id, NOW + 2);

		expect(code(claimSlot(db, slot.id, mira.id, NOW + 3))).toBe('ok');
		expect(stored(db, slot.id)).toMatchObject({
			status: 'claimed',
			claimedBy: mira.id,
			claimedAt: NOW + 3,
			releasedBy: null
		});
	});

	it('is for the claimer only: the owner, another friend, a stranger and a made-up id get not_found', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		const open = insertSlot(db, ana.id, { startsAt: NOW + 3 * HOUR }, NOW);

		const answers = [
			releaseSlot(db, slot.id, ana.id, NOW),
			releaseSlot(db, slot.id, mira.id, NOW),
			releaseSlot(db, slot.id, niko.id, NOW),
			releaseSlot(db, open.id, bob.id, NOW),
			releaseSlot(db, 'no-such-slot', bob.id, NOW)
		];

		for (const answer of answers) {
			expect(answer).toEqual({
				ok: false,
				error: { code: 'not_found', message: 'You no longer have this one' }
			});
		}
		expect(stored(db, slot.id)).toEqual(slot);
	});

	it('refuses after the end and after the owner cancelled', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const over = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id },
			NOW
		);
		const cancelled = insertSlot(db, ana.id, { status: 'cancelled', claimedBy: bob.id }, NOW);

		expect(code(releaseSlot(db, over.id, bob.id, NOW))).toBe('ended');
		expect(code(releaseSlot(db, cancelled.id, bob.id, NOW))).toBe('cancelled');
		expect(stored(db, over.id)).toEqual(over);
		expect(stored(db, cancelled.id)).toEqual(cancelled);
	});

	it('answers a former claimer or joiner who is no longer a friend as a made-up id, also on a slot that is over', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const over = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - HOUR, endsAt: NOW, claimedBy: bob.id, joiners: [mira.id] },
			NOW - HOUR
		);
		const cancelled = insertSlot(
			db,
			ana.id,
			{ status: 'cancelled', claimedBy: bob.id, joiners: [mira.id] },
			NOW
		);
		expect(code(releaseSlot(db, over.id, bob.id, NOW))).toBe('ended');
		removeFriendship(db, ana.id, bob.id, NOW);
		removeFriendship(db, ana.id, mira.id, NOW);

		const madeUp = releaseSlot(db, 'no-such-slot', bob.id, NOW);
		expect(code(madeUp)).toBe('not_found');
		for (const slot of [over, cancelled]) {
			for (const former of [bob, mira]) {
				expect(releaseSlot(db, slot.id, former.id, NOW)).toEqual(madeUp);
				// Cancelling was never theirs: the same answer as for anyone but the owner.
				expect(code(cancelSlot(db, slot.id, former.id, NOW))).toBe('not_found');
			}
			expect(stored(db, slot.id)).toEqual(slot);
		}
	});

	it('says nothing about a slot to a former claimer who is no longer a friend', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const reopened = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		const cancelled = insertSlot(db, ana.id, { status: 'cancelled', claimedBy: bob.id }, NOW);
		removeFriendship(db, ana.id, bob.id, NOW);

		expect(code(releaseSlot(db, reopened.id, bob.id, NOW))).toBe('not_found');
		expect(code(releaseSlot(db, cancelled.id, bob.id, NOW))).toBe('not_found');
		// Unfriending reopened it without naming anyone.
		expect(stored(db, reopened.id)).toMatchObject({ status: 'open', releasedBy: null });
	});
});
