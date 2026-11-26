// What one person may see of a slot. Every slot that leaves this module went through `classify`,
// which is the single place the visibility rules live:
// - a slot is seen by its owner and its owner's friends, nobody else;
// - a slot that has ended is seen by nobody (it is filtered out before `classify`);
// - a cancelled slot is seen only by the friend who had claimed it;
// - who claimed a slot is known to the owner and the claimer, not to other friends;
// - phone numbers and reach notes pass only between the owner and the claimer of a claimed slot.

import { and, asc, eq, gt, inArray, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '#lib/server/db/open.ts';
import { slots, users } from '#lib/server/db/schema.ts';
import { areFriends, listFriends } from '#lib/server/friends/index.ts';

/** What every viewer of a slot gets. Times are UTC epoch milliseconds. */
export type SlotCore = {
	id: string;
	/** The owner's display name, also when the viewer is the owner. */
	ownerName: string;
	startsAt: number;
	endsAt: number;
	note: string | null;
};

/**
 * One slot as one viewer sees it. `view` says who the viewer is to the slot and what state it is
 * in; a name is present only on the views that may show it.
 */
export type FeedRow = SlotCore &
	(
		| { view: 'mine-open' }
		/** My slot, taken by `claimerName`. */
		| { view: 'mine-claimed'; claimerName: string }
		/** My slot, open again because `releaserName` gave it back. */
		| { view: 'mine-released'; releaserName: string }
		/** A friend's slot I can claim. */
		| { view: 'open' }
		/** A friend's slot I hold. */
		| { view: 'claimed-by-me' }
		/** A friend's slot someone else holds. Who is not said. */
		| { view: 'taken' }
		/** A friend's slot I held, which they then cancelled. */
		| { view: 'cancelled-on-me' }
	);

export type SlotView = FeedRow['view'];

/** How to reach the other party of a claimed slot. Either part may be missing. */
export type Contact = { phone: string | null; reachNote: string | null };

/**
 * A `FeedRow` for the slot's own page. The two claimed views also carry how to reach the other
 * person: the claimer's details for the owner, the owner's for the claimer.
 */
export type SlotDetail = SlotCore &
	(
		| { view: 'mine-open' }
		| { view: 'mine-claimed'; claimerName: string; contact: Contact }
		| { view: 'mine-released'; releaserName: string }
		| { view: 'open' }
		| { view: 'claimed-by-me'; contact: Contact }
		| { view: 'taken' }
		| { view: 'cancelled-on-me' }
	);

const owner = alias(users, 'owner');
const claimer = alias(users, 'claimer');
const releaser = alias(users, 'releaser');

/** Slots that have not ended and match `where`, with the names `classify` may hand out. */
function liveSlots(db: Db, where: SQL | undefined, now: number) {
	return db
		.select({
			id: slots.id,
			ownerId: slots.ownerId,
			startsAt: slots.startsAt,
			endsAt: slots.endsAt,
			note: slots.note,
			status: slots.status,
			claimedBy: slots.claimedBy,
			releasedBy: slots.releasedBy,
			ownerName: owner.displayName,
			claimerName: claimer.displayName,
			releaserName: releaser.displayName
		})
		.from(slots)
		.innerJoin(owner, eq(owner.id, slots.ownerId))
		.leftJoin(claimer, eq(claimer.id, slots.claimedBy))
		.leftJoin(releaser, eq(releaser.id, slots.releasedBy))
		.where(and(gt(slots.endsAt, now), where))
		.orderBy(asc(slots.startsAt), asc(slots.id));
}

type LiveSlot = ReturnType<ReturnType<typeof liveSlots>['all']>[number];

/**
 * The row as `viewerId` may see it, or `null` when they may not see it at all. The result is
 * built field by field, so nothing else on the row can leave with it. `isFriendOfViewer` answers
 * for any other person's id.
 */
function classify(
	row: LiveSlot,
	viewerId: string,
	isFriendOfViewer: (userId: string) => boolean
): FeedRow | null {
	const core: SlotCore = {
		id: row.id,
		ownerName: row.ownerName,
		startsAt: row.startsAt,
		endsAt: row.endsAt,
		note: row.note
	};

	if (row.ownerId === viewerId) {
		if (row.status === 'open') {
			// Named only while still a friend: unfriending leaves `released_by` on the row.
			if (
				row.releasedBy !== null &&
				row.releaserName !== null &&
				isFriendOfViewer(row.releasedBy)
			) {
				return { ...core, view: 'mine-released', releaserName: row.releaserName };
			}
			return { ...core, view: 'mine-open' };
		}
		// The same test for the claimer. Unfriending reopens a claimed slot, so this guards the
		// name, and the contact details that follow it, against a friendship ended any other way.
		if (
			row.status === 'claimed' &&
			row.claimedBy !== null &&
			row.claimerName !== null &&
			isFriendOfViewer(row.claimedBy)
		) {
			return { ...core, view: 'mine-claimed', claimerName: row.claimerName };
		}
		// Two cases end here, both gone for the owner too: a cancelled slot, and a claimed slot
		// whose claimer no longer exists or is no longer the owner's friend.
		return null;
	}

	if (!isFriendOfViewer(row.ownerId)) return null;
	if (row.status === 'open') return { ...core, view: 'open' };
	if (row.status === 'claimed') {
		return row.claimedBy === viewerId
			? { ...core, view: 'claimed-by-me' }
			: { ...core, view: 'taken' };
	}
	return row.claimedBy === viewerId ? { ...core, view: 'cancelled-on-me' } : null;
}

/**
 * The home screen's slots for `viewerId`, earliest start first: their own and their friends'
 * slots that are open or claimed and have not ended, plus slots a friend cancelled while the
 * viewer held them (until those would have ended). Nothing that ended, and no counts of anything.
 */
export function listFeed(db: Db, viewerId: string, now: number): FeedRow[] {
	const friendIds = new Set(listFriends(db, viewerId).map((friend) => friend.id));
	return liveSlots(db, inArray(slots.ownerId, [viewerId, ...friendIds]), now)
		.all()
		.flatMap((row) => classify(row, viewerId, (userId) => friendIds.has(userId)) ?? []);
}

function contactOf(db: Db, userId: string | null): Contact {
	const person =
		userId === null
			? undefined
			: db
					.select({ phone: users.phone, reachNote: users.reachNote })
					.from(users)
					.where(eq(users.id, userId))
					.get();
	return person ?? { phone: null, reachNote: null };
}

/**
 * One slot under the same rules as the feed, or `null` when `viewerId` may not see it: it does
 * not exist, has ended, belongs to someone who is not their friend, or was cancelled and they
 * were not its claimer. The caller cannot tell these apart, and should not.
 */
export function getSlotForViewer(
	db: Db,
	slotId: string,
	viewerId: string,
	now: number
): SlotDetail | null {
	const row = liveSlots(db, eq(slots.id, slotId), now).get();
	if (!row) return null;
	const seen = classify(row, viewerId, (userId) => areFriends(db, viewerId, userId));
	if (!seen) return null;
	if (seen.view === 'mine-claimed') return { ...seen, contact: contactOf(db, row.claimedBy) };
	if (seen.view === 'claimed-by-me') return { ...seen, contact: contactOf(db, row.ownerId) };
	return seen;
}
