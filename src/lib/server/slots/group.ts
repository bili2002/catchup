// The rules for making a claimed slot a small group: the owner or the claimer opens it to their
// mutual friends, who can then join and leave. Who is on a call is kept in seats.ts; what a
// person may *see* is in views.ts.
//
// Every rule here is ONE `immediate` write transaction: it takes the database's write lock before
// its first read, so nothing (another request, the browser tests' seed, an unfriending) can
// change the slot, its seats or a friendship between the look and the change. That is what keeps
// the last seat from being taken twice, and what lets each refusal say exactly why.
//
// That holds when a rule is called at top level or inside a caller's own `immediate` transaction
// (it then runs as a savepoint under the caller's lock). Never call one inside a deferred
// transaction that has already read: the `immediate` is then silently a savepoint with no lock
// of its own, and it throws `SQLITE_BUSY_SNAPSHOT` if another process wrote in between.
//
// A person who may not see the slot (`seenBy`: no longer the owner's friend, or not in its
// audience) gets, from every rule, the answer a made-up id gets, whatever they were to the slot
// before and whatever became of it.

import { eq } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import { slots } from '#lib/server/db/schema.ts';
import { areFriends } from '#lib/server/friends/index.ts';
import { err, ok, type Result } from '#lib/server/result.ts';
import { notVisible } from '#lib/server/slots/actions.ts';
import { canSeeSlot } from '#lib/server/slots/audience.ts';
import {
	hasFreeSeat,
	joinersOf,
	peopleOnCall,
	seatJoiner,
	unseatJoiner
} from '#lib/server/slots/seats.ts';

export type OpenToMutualsErrorCode = 'not_found' | 'not_claimed' | 'cancelled' | 'ended';
export type CloseToMutualsErrorCode =
	'not_found' | 'not_claimed' | 'has_joiners' | 'cancelled' | 'ended';
export type JoinSlotErrorCode = 'not_visible' | 'full' | 'ended' | 'already_joined';
export type LeaveSlotErrorCode = 'not_joined' | 'cancelled' | 'ended';

function slotRow(tx: Db, slotId: string) {
	return tx
		.select({
			ownerId: slots.ownerId,
			status: slots.status,
			endsAt: slots.endsAt,
			claimedBy: slots.claimedBy,
			openedAt: slots.openedAt
		})
		.from(slots)
		.where(eq(slots.id, slotId))
		.get();
}

/**
 * When the slot was opened (`null`: it is not), if `userId` is one of the two people of its call
 * and may open or close it: it is claimed and not over, and they are its owner or its claimer.
 * Otherwise the refusal.
 *
 * `not_found` covers "no such slot" and "not one of its two people", and a call whose two people
 * are no longer friends (neither of them sees it then; see views.ts). A claimer who is no longer
 * the owner's friend gets it whatever became of the slot, cancelled or over.
 */
function asOneOfTheTwo(
	tx: Db,
	slotId: string,
	userId: string,
	now: number
): Result<{ openedAt: number | null }, 'not_found' | 'not_claimed' | 'cancelled' | 'ended'> {
	const slot = slotRow(tx, slotId);
	if (!slot || (slot.ownerId !== userId && slot.claimedBy !== userId)) {
		return err('not_found', "That one's gone");
	}
	if (slot.claimedBy === userId && !canSeeSlot(tx, slotId, userId)) {
		return err('not_found', "That one's gone");
	}
	if (slot.status === 'cancelled') return err('cancelled', 'This one was already cancelled');
	// Only the owner gets this far on an open slot: `claimed_by` is empty on it.
	if (slot.status === 'open' || slot.claimedBy === null) {
		return err('not_claimed', 'Nobody has this one at the moment');
	}
	if (!canSeeSlot(tx, slotId, slot.claimedBy)) return err('not_found', "That one's gone");
	if (slot.endsAt <= now) return err('ended', 'This one has already ended');
	return ok({ openedAt: slot.openedAt });
}

/**
 * The owner or the claimer of a claimed slot opens it to the people who are friends with both of
 * them, who can then join (up to `GROUP_MAX_PEOPLE` on the call). `firstTime` is false when it
 * was open already (a second tap, or the other of the two got there first): nothing changes
 * then, and nobody needs telling again.
 */
export function openToMutuals(
	db: Db,
	slotId: string,
	byUserId: string,
	now: number
): Result<{ firstTime: boolean }, OpenToMutualsErrorCode> {
	return db.transaction(
		(tx) => {
			const slot = asOneOfTheTwo(tx, slotId, byUserId, now);
			if (!slot.ok) return slot;
			if (slot.value.openedAt !== null) return ok({ firstTime: false });
			tx.update(slots).set({ openedAt: now }).where(eq(slots.id, slotId)).run();
			return ok({ firstTime: true });
		},
		{ behavior: 'immediate' }
	);
}

/**
 * The owner or the claimer closes the slot to their mutual friends again, which they can do only
 * while nobody has joined. Nothing is kept of it having been open, and closing one that is not
 * open answers the same as closing one that is.
 */
export function closeToMutuals(
	db: Db,
	slotId: string,
	byUserId: string,
	now: number
): Result<void, CloseToMutualsErrorCode> {
	return db.transaction(
		(tx) => {
			const slot = asOneOfTheTwo(tx, slotId, byUserId, now);
			if (!slot.ok) return slot;
			if (joinersOf(tx, slotId).length > 0) {
				return err('has_joiners', 'Someone has already joined');
			}
			tx.update(slots).set({ openedAt: null }).where(eq(slots.id, slotId)).run();
			return ok(undefined);
		},
		{ behavior: 'immediate' }
	);
}

/**
 * A mutual friend joins an opened catch-up: the slot is claimed, opened and not over, and at that
 * moment the person may see it (`seenBy`: a friend of its owner, in its audience) AND is a friend
 * of its current claimer.
 *
 * `not_visible` is the one answer for a slot that does not exist, is not claimed, is not opened,
 * or whose owner and claimer are not both the person's friends, or that is for friends that do
 * not include them, so a friend of only one of the two (or of neither, or one left out) learns
 * nothing from trying, and neither does someone who was on the call
 * and is no longer the owner's friend. `full` means the last seat went a moment
 * before. `already_joined` means they are on the call already, as a joiner, or as its owner or
 * claimer (someone promoted since their page was drawn): treat it as success on a screen.
 */
export function joinSlot(
	db: Db,
	slotId: string,
	userId: string,
	now: number
): Result<void, JoinSlotErrorCode> {
	return db.transaction(
		(tx) => {
			const slot = slotRow(tx, slotId);
			if (!slot || slot.status !== 'claimed') return notVisible();
			// Before anything is said of the slot, also to someone who was on its call.
			if (!canSeeSlot(tx, slotId, userId)) return notVisible();
			const people = peopleOnCall(tx, slotId);
			if (people.some((person) => person.userId === userId)) {
				if (slot.endsAt <= now) return err('ended', 'This one has already ended');
				return err('already_joined', "You're already on this one");
			}
			if (
				slot.openedAt === null ||
				slot.claimedBy === null ||
				!areFriends(tx, userId, slot.claimedBy)
			) {
				return notVisible();
			}
			if (slot.endsAt <= now) return err('ended', 'This one has already ended');
			if (!hasFreeSeat(people.filter((person) => person.role === 'joiner').length)) {
				return err('full', 'This one filled up a moment ago');
			}
			seatJoiner(tx, slotId, userId, now);
			return ok(undefined);
		},
		{ behavior: 'immediate' }
	);
}

/**
 * A joiner leaves a catch-up that is still on. Their seat is free for another mutual friend, and
 * the slot stays opened.
 *
 * `not_joined` is the answer for anyone who holds no joiner's seat on it: a second leave, a
 * made-up id, and also the owner and the claimer, who cancel and give back instead (so a stale
 * "can't make it" from someone promoted to claimer changes nothing). Treat it as "already done".
 */
export function leaveSlot(
	db: Db,
	slotId: string,
	userId: string,
	now: number
): Result<void, LeaveSlotErrorCode> {
	return db.transaction(
		(tx) => {
			const slot = slotRow(tx, slotId);
			// Asked of the rows as they stand: a cancelled slot keeps its joiners. Someone who may no
			// longer see the slot learns nothing more about it.
			if (
				!slot ||
				!joinersOf(tx, slotId).some((joiner) => joiner.userId === userId) ||
				!canSeeSlot(tx, slotId, userId)
			) {
				return err('not_joined', "You're not on this one any more");
			}
			if (slot.status === 'cancelled') return err('cancelled', 'This one was already cancelled');
			if (slot.endsAt <= now) return err('ended', 'This one has already ended');
			unseatJoiner(tx, slotId, userId);
			return ok(undefined);
		},
		{ behavior: 'immediate' }
	);
}
