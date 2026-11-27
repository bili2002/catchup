// Who is on a catch-up. The one module that reads or writes `slot_participants`.
//
// A claimed slot is a call between its owner and its claimer (both on the `slots` row). Once one
// of them has opened it, mutual friends can join; each joiner is a row in `slot_participants`.
// What holds between the two tables:
// - a slot that is `open` has no joiners, is not opened and has no chat;
// - a slot has joiners only while it is opened (it cannot be closed again once someone joined);
// - a cancelled slot keeps its claimer and its joiner rows, which is how they still see it.
//
// This module imports only the schema and chat/store.ts (itself only the schema and the id maker),
// so the friends module can use it without a cycle. Whether someone MAY join, leave, open or close is
// decided in group.ts; what anyone may see, in views.ts.

import { and, asc, eq, gt, isNotNull, lte, notExists, sql } from 'drizzle-orm';
import { eraseChat } from '#lib/server/chat/store.ts';
import type { Db } from '#lib/server/db/open.ts';
import { slotParticipants, slots, users } from '#lib/server/db/schema.ts';

/** The most people on one call: the owner, the claimer and four joiners. */
export const GROUP_MAX_PEOPLE = 6;

/**
 * True while a catch-up that `joinerCount` people have joined has a seat left. The one test both
 * for offering to join (views.ts) and for joining (group.ts).
 */
export function hasFreeSeat(joinerCount: number): boolean {
	return 2 + joinerCount < GROUP_MAX_PEOPLE;
}

export type SeatRole = 'owner' | 'claimer' | 'joiner';

/**
 * One person on a call. `since` is when they came on it: the slot's creation for the owner, the
 * claim for the claimer (for someone promoted from joiner, the moment they joined), the join for
 * a joiner.
 */
export type Seat = { userId: string; role: SeatRole; since: number };

/**
 * The joiners of slot `slotId` with their names, in the order they joined (by `joined_at`, then
 * `user_id`), whatever the slot's status: on a cancelled slot these are the people it was
 * cancelled on. For views.ts and `cancelSlot`; anything asking "who is on the call" wants
 * `peopleOnCall`.
 */
export function joinersOf(
	db: Db,
	slotId: string
): { userId: string; name: string; joinedAt: number }[] {
	return db
		.select({
			userId: slotParticipants.userId,
			name: users.displayName,
			joinedAt: slotParticipants.joinedAt
		})
		.from(slotParticipants)
		.innerJoin(users, eq(users.id, slotParticipants.userId))
		.where(eq(slotParticipants.slotId, slotId))
		.orderBy(asc(slotParticipants.joinedAt), asc(slotParticipants.userId))
		.all();
}

/**
 * The people on the call of slot `slotId`: the owner, then the claimer, then the joiners in the
 * order they joined. Empty unless the slot is `claimed`: an open slot has no call yet, and a
 * cancelled one has none any more.
 *
 * It takes no `now`, so it does not know whether the slot has ended: a caller for whom that
 * matters must test `ends_at > now` itself.
 */
export function peopleOnCall(db: Db, slotId: string): Seat[] {
	const slot = db
		.select({
			ownerId: slots.ownerId,
			status: slots.status,
			claimedBy: slots.claimedBy,
			claimedAt: slots.claimedAt,
			createdAt: slots.createdAt
		})
		.from(slots)
		.where(eq(slots.id, slotId))
		.get();
	if (!slot || slot.status !== 'claimed') return [];
	const people: Seat[] = [{ userId: slot.ownerId, role: 'owner', since: slot.createdAt }];
	// A claimer whose account is gone leaves the slot `claimed` with nobody in that seat.
	if (slot.claimedBy !== null && slot.claimedAt !== null) {
		people.push({ userId: slot.claimedBy, role: 'claimer', since: slot.claimedAt });
	}
	for (const joiner of joinersOf(db, slotId)) {
		people.push({ userId: joiner.userId, role: 'joiner', since: joiner.joinedAt });
	}
	return people;
}

/** Writes `userId`'s joiner row. The caller has decided, in the same transaction, that they may. */
export function seatJoiner(tx: Db, slotId: string, userId: string, now: number): void {
	tx.insert(slotParticipants).values({ slotId, userId, joinedAt: now }).run();
}

/** Deletes `userId`'s joiner row on slot `slotId`. True if there was one. */
export function unseatJoiner(tx: Db, slotId: string, userId: string): boolean {
	return (
		tx
			.delete(slotParticipants)
			.where(and(eq(slotParticipants.slotId, slotId), eq(slotParticipants.userId, userId)))
			.run().changes === 1
	);
}

/**
 * The claimer of slot `slotId` is going (they gave it back, or the owner and they stopped being
 * friends). Call it inside the caller's own `immediate` transaction.
 *
 * - With joiners, the earliest one (by `joined_at`, then `user_id`) takes the claimer's place:
 *   they become `claimed_by`, `claimed_at` becomes the moment they joined, and their joiner row
 *   goes. The slot stays claimed and opened, and the other joiners stay, friends of the new
 *   claimer or not. The id comes back as `promotedId`. The call goes on, and so does its chat.
 * - With none, the slot is `open` again, and no longer opened to anyone. Its chat is erased: the
 *   next claimer starts a new one.
 *
 * A slot that is not claimed, or has ended, is left alone.
 */
export function vacateClaim(tx: Db, slotId: string, now: number): { promotedId: string | null } {
	const live = and(eq(slots.id, slotId), eq(slots.status, 'claimed'), gt(slots.endsAt, now));
	if (!tx.select({ id: slots.id }).from(slots).where(live).get()) return { promotedId: null };

	const [next] = joinersOf(tx, slotId);
	if (next) {
		tx.update(slots).set({ claimedBy: next.userId, claimedAt: next.joinedAt }).where(live).run();
		unseatJoiner(tx, slotId, next.userId);
		return { promotedId: next.userId };
	}
	tx.update(slots)
		.set({ status: 'open', claimedBy: null, claimedAt: null, openedAt: null })
		.where(live)
		.run();
	eraseChat(tx, slotId);
	return { promotedId: null };
}

/**
 * For the hourly cleanup: a slot that ended while opened, with nobody having joined, stops saying
 * it was opened. Ended claimed slots are kept for good, and nothing is to record that a catch-up
 * was opened and nobody came. One with joiners keeps `opened_at`: its joiner rows say as much.
 */
export function forgetUnjoinedOpenings(tx: Db, now: number): void {
	tx.update(slots)
		.set({ openedAt: null })
		.where(
			and(
				lte(slots.endsAt, now),
				isNotNull(slots.openedAt),
				notExists(
					tx
						.select({ found: sql`1` })
						.from(slotParticipants)
						.where(eq(slotParticipants.slotId, slots.id))
				)
			)
		)
		.run();
}
