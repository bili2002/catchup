// The rules for changing a slot: post, cancel, claim, give back. Opening a claimed slot to mutual
// friends, joining and leaving are in group.ts; what a person may *see* is in views.ts.

import { and, asc, eq, gt, inArray, lt, ne } from 'drizzle-orm';
import { eraseChat } from '#lib/server/chat/store.ts';
import type { Db } from '#lib/server/db/open.ts';
import { slots, type Slot } from '#lib/server/db/schema.ts';
import { newId } from '#lib/server/ids.ts';
import { err, ok, type Result } from '#lib/server/result.ts';
import {
	canSeeSlot,
	seenBy,
	settleAudience,
	writeAudience,
	type AudienceChoice,
	type AudienceErrorCode
} from '#lib/server/slots/audience.ts';
import { joinersOf, vacateClaim } from '#lib/server/slots/seats.ts';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The shortest slot, and the least that must be left of one when it is posted: 10 minutes. */
export const SLOT_MIN_MS = 10 * MINUTE_MS;
/** The longest slot: 6 hours. */
export const SLOT_MAX_MS = 6 * HOUR_MS;
/** How far ahead a slot may start: 7 days. */
export const SLOT_MAX_AHEAD_MS = 7 * DAY_MS;
export const SLOT_NOTE_MAX_LENGTH = 80;

/** A slot somebody can still see or take: not cancelled. Whether it has ended is a separate test. */
const LIVE_STATUSES = ['open', 'claimed'] as const;

export type CreateSlotErrorCode =
	| 'invalid_time'
	| 'end_before_start'
	| 'too_short'
	| 'too_long'
	| 'already_ended'
	| 'too_little_left'
	| 'too_far_ahead'
	| 'note_too_long'
	| AudienceErrorCode
	| 'overlap';

/** The poster's own slot that a new one would overlap. */
export type SlotClash = { id: string; startsAt: number; endsAt: number };

/**
 * `overlap` also says which slot is in the way, so a screen can name its time range in the
 * viewer's zone (the message itself has no clock time in it).
 */
export type CreateSlotError =
	| { code: Exclude<CreateSlotErrorCode, 'overlap'>; message: string }
	| { code: 'overlap'; message: string; clash: SlotClash };

/** A `Result<Slot, CreateSlotErrorCode>` whose `overlap` error carries the clash. */
export type CreateSlotResult = { ok: true; value: Slot } | { ok: false; error: CreateSlotError };

export type CancelSlotErrorCode = 'not_found' | 'already_cancelled' | 'ended';
export type ClaimSlotErrorCode =
	'not_visible' | 'own_slot' | 'already_claimed' | 'already_yours' | 'ended';
export type ReleaseSlotErrorCode = 'not_found' | 'cancelled' | 'ended';

/**
 * Posts "I'm free from `startsAt` to `endsAt`" (UTC epoch milliseconds) for `ownerId`.
 *
 * Refused when the times are not whole numbers, the end is not after the start, the window is
 * shorter than 10 minutes or longer than 6 hours, it has already ended or has less than 10 minutes
 * left, it starts more than 7 days ahead, the note is over 80 characters, or it overlaps another
 * of the owner's slots that is open or claimed and has not ended. A start in the past is fine as
 * long as 10 minutes remain: that is what "free now" is by the time the request arrives. The note
 * is trimmed; an empty one is stored as `null`.
 *
 * `audience` (default: all friends) is who among the owner's friends will see it, checked against
 * their friends at this moment (`settleAudience`): refused when `only` names none of them or
 * `except` names all of them.
 */
export function createSlot(
	db: Db,
	ownerId: string,
	input: {
		startsAt: number;
		endsAt: number;
		note?: string | null;
		audience?: AudienceChoice;
	},
	now: number
): CreateSlotResult {
	const { startsAt, endsAt } = input;
	if (!Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt)) {
		return err('invalid_time', 'Pick a start and an end time');
	}
	if (endsAt <= startsAt) return err('end_before_start', 'The end has to be after the start');
	if (endsAt - startsAt < SLOT_MIN_MS) {
		return err('too_short', `Make it at least ${SLOT_MIN_MS / MINUTE_MS} minutes`);
	}
	if (endsAt - startsAt > SLOT_MAX_MS) {
		return err('too_long', `Keep it to ${SLOT_MAX_MS / HOUR_MS} hours or less`);
	}
	if (endsAt <= now) return err('already_ended', 'That time has already passed');
	// Friends are told about a new slot; one that is all but over would call them for nothing.
	if (endsAt - now < SLOT_MIN_MS) {
		return err(
			'too_little_left',
			`There are less than ${SLOT_MIN_MS / MINUTE_MS} minutes left of that`
		);
	}
	if (startsAt > now + SLOT_MAX_AHEAD_MS) {
		return err('too_far_ahead', `Pick a start within the next ${SLOT_MAX_AHEAD_MS / DAY_MS} days`);
	}
	const note = input.note?.trim() ?? '';
	// Counted in code points, as the users module counts names: a simple emoji is one, not two.
	if ([...note].length > SLOT_NOTE_MAX_LENGTH) {
		return err('note_too_long', `Keep the note to ${SLOT_NOTE_MAX_LENGTH} characters or fewer`);
	}

	// One write transaction, so two posts by the same person cannot both pass the overlap check,
	// and the friends the audience is checked against are the friends it is written for.
	return db.transaction(
		(tx): CreateSlotResult => {
			const audience = settleAudience(tx, ownerId, input.audience ?? { mode: 'all', userIds: [] });
			if (!audience.ok) return audience;
			const clash = tx
				.select({ id: slots.id, startsAt: slots.startsAt, endsAt: slots.endsAt })
				.from(slots)
				.where(
					and(
						eq(slots.ownerId, ownerId),
						inArray(slots.status, LIVE_STATUSES),
						// A slot that is over is never in the way, and is never mentioned again.
						gt(slots.endsAt, now),
						lt(slots.startsAt, endsAt),
						gt(slots.endsAt, startsAt)
					)
				)
				.orderBy(asc(slots.startsAt))
				.limit(1)
				.get();
			if (clash) {
				return {
					ok: false,
					error: { code: 'overlap', message: 'You already have a slot at that time', clash }
				};
			}
			const slot = tx
				.insert(slots)
				.values({
					id: newId(),
					ownerId,
					startsAt,
					endsAt,
					note: note === '' ? null : note,
					createdAt: now,
					audience: audience.value.mode
				})
				.returning()
				.get();
			writeAudience(tx, slot.id, audience.value.userIds);
			return ok(slot);
		},
		{ behavior: 'immediate' }
	);
}

/**
 * The owner takes a slot back while it is open or claimed and has not ended. The claimer, if
 * there was one, stays on the row, and so do the joiner rows (that is how those people alone still
 * see it, as cancelled). They come back as `previousClaimerId` and `joinerIds` (in the order they
 * joined) for the notifications. The call's chat is erased.
 *
 * One write transaction, so the people returned are exactly the people it was cancelled on.
 *
 * `not_found` covers both "no such slot" and "not yours".
 */
export function cancelSlot(
	db: Db,
	slotId: string,
	ownerId: string,
	now: number
): Result<{ previousClaimerId: string | null; joinerIds: string[] }, CancelSlotErrorCode> {
	return db.transaction(
		(tx) => {
			const mine = and(eq(slots.id, slotId), eq(slots.ownerId, ownerId));
			const cancelled = tx
				.update(slots)
				.set({ status: 'cancelled', cancelledAt: now })
				.where(and(mine, inArray(slots.status, LIVE_STATUSES), gt(slots.endsAt, now)))
				.returning({ claimedBy: slots.claimedBy })
				.get();
			if (cancelled) {
				eraseChat(tx, slotId);
				return ok({
					previousClaimerId: cancelled.claimedBy,
					joinerIds: joinersOf(tx, slotId).map((joiner) => joiner.userId)
				});
			}

			// Nothing changed. Look once more, only to say why.
			const slot = tx.select({ status: slots.status }).from(slots).where(mine).get();
			if (!slot) return err('not_found', "That one's gone");
			if (slot.status === 'cancelled') {
				return err('already_cancelled', 'You already cancelled this one');
			}
			return err('ended', 'This one has already ended');
		},
		{ behavior: 'immediate' }
	);
}

/**
 * The one answer for a slot the person may not see, whatever the reason (also `joinSlot`'s, in
 * group.ts). A fresh object each time: callers own the result they get.
 */
export function notVisible() {
	return err('not_visible', "That one's gone — see who else is free");
}

/**
 * A friend of the owner takes an open slot. One conditional UPDATE decides it: the slot must be
 * open and not over, and one the claimer may see (`seenBy`: a friend of its owner, in its
 * audience), all in that one statement. Whoever changes the row wins; everybody else gets a typed
 * refusal.
 *
 * `not_visible` is the answer for a slot that does not exist, belongs to someone who is not the
 * claimer's friend, is for friends that do not include them, or was cancelled, so a guessed id
 * tells a stranger nothing, and a friend left out learns nothing. `already_yours`
 * means this person holds the claim already (a double tap): treat it as success on a screen.
 */
export function claimSlot(
	db: Db,
	slotId: string,
	claimerId: string,
	now: number
): Result<void, ClaimSlotErrorCode> {
	const changes = db
		.update(slots)
		.set({ status: 'claimed', claimedBy: claimerId, claimedAt: now, releasedBy: null })
		.where(
			and(
				eq(slots.id, slotId),
				eq(slots.status, 'open'),
				gt(slots.endsAt, now),
				ne(slots.ownerId, claimerId),
				seenBy(db, claimerId)
			)
		)
		.run().changes;
	if (changes === 1) return ok(undefined);

	// Nothing changed. Look once more, only to say why.
	const slot = db
		.select({
			ownerId: slots.ownerId,
			status: slots.status,
			endsAt: slots.endsAt,
			claimedBy: slots.claimedBy
		})
		.from(slots)
		.where(eq(slots.id, slotId))
		.get();
	if (!slot) return notVisible();
	if (slot.ownerId === claimerId) return err('own_slot', 'This is your own slot');
	if (!canSeeSlot(db, slotId, claimerId) || slot.status === 'cancelled') return notVisible();
	if (slot.endsAt <= now) return err('ended', 'This one has already ended');
	if (slot.claimedBy === claimerId) return err('already_yours', 'You already have this one');
	return err('already_claimed', 'Someone got there a moment before you');
}

/**
 * The claimer gives a slot back before it ends.
 *
 * - With nobody else on it, it is open again for the owner's friends (and no longer opened to
 *   mutual friends), and the owner can see who gave it back until someone else claims it.
 * - With joiners, the earliest of them takes the claimer's place (see `vacateClaim`) and comes
 *   back as `promotedId`. The slot stays claimed, and nothing records who left.
 *
 * One write transaction: nobody can join or leave between the look and the change.
 *
 * `not_found` covers "no such slot" and "not claimed by you" alike.
 */
export function releaseSlot(
	db: Db,
	slotId: string,
	claimerId: string,
	now: number
): Result<{ promotedId: string | null }, ReleaseSlotErrorCode> {
	return db.transaction(
		(tx) => {
			const mine = and(eq(slots.id, slotId), eq(slots.claimedBy, claimerId));
			const held = tx
				.select({ id: slots.id })
				.from(slots)
				// Only someone who may see the slot holds it: the slot rules show nobody else a call.
				.where(and(mine, eq(slots.status, 'claimed'), gt(slots.endsAt, now), seenBy(tx, claimerId)))
				.get();
			if (held) {
				const { promotedId } = vacateClaim(tx, slotId, now);
				if (promotedId === null) {
					tx.update(slots).set({ releasedBy: claimerId }).where(eq(slots.id, slotId)).run();
				}
				return ok({ promotedId });
			}

			// Nothing changed. Look once more, only to say why.
			const slot = tx
				.select({ ownerId: slots.ownerId, status: slots.status })
				.from(slots)
				.where(mine)
				.get();
			// Someone who is no longer the owner's friend learns nothing more about the slot.
			if (!slot || !canSeeSlot(tx, slotId, claimerId)) {
				return err('not_found', 'You no longer have this one');
			}
			if (slot.status === 'cancelled') return err('cancelled', 'This one was already cancelled');
			return err('ended', 'This one has already ended');
		},
		{ behavior: 'immediate' }
	);
}
