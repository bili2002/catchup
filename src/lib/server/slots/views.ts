// What one person may see of a slot. Every slot that leaves this module was read under `seenBy`
// (audience.ts: WHETHER a person sees a slot at all) and then went through `classify`, the single
// place the rules for WHAT they see of it live:
// - a slot is seen by its owner and the owner's friends its audience is for, nobody else;
// - a slot that has ended is seen by nobody (it is filtered out before `classify`);
// - a cancelled slot is seen only by the friends who were on its call (its claimer, its joiners);
// - who claimed a slot is known to the owner and the claimer, not to other friends, unless one of
//   the two opened it to their mutual friends: then the people who are friends with BOTH learn
//   the claimer's name and may join, and nobody else learns anything new;
// - a mutual friend who has not joined learns the names of the joiners who are their own friends
//   and only how many others there are; the people on the call see every name on it;
// - phone numbers pass only between people on the same call who are friends. Reach notes pass to
//   nobody: `reachNote` is always `null` (see `contactOf`).

import { and, asc, eq, gt, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '#lib/server/db/open.ts';
import { slots, users } from '#lib/server/db/schema.ts';
import { areFriends, listFriends } from '#lib/server/friends/index.ts';
import { seenBy } from '#lib/server/slots/audience.ts';
import { hasFreeSeat, joinersOf } from '#lib/server/slots/seats.ts';

/** What every viewer of a slot gets. Times are UTC epoch milliseconds. */
export type SlotCore = {
	id: string;
	/** The owner's display name, also when the viewer is the owner. */
	ownerName: string;
	startsAt: number;
	endsAt: number;
	note: string | null;
};

/** Someone who joined a catch-up, as a feed row names them. */
export type Joiner = { name: string };

/**
 * One slot as one viewer sees it. `view` says who the viewer is to the slot and what state it is
 * in; a name is present only on the views that may show it.
 */
export type FeedRow = SlotCore &
	(
		| { view: 'mine-open' }
		/**
		 * My slot, taken by `claimerName`. `opened` says whether our mutual friends may join, and
		 * `others` who has, in the order they joined.
		 */
		| { view: 'mine-claimed'; claimerName: string; opened: boolean; others: Joiner[] }
		/** My slot, open again because `releaserName` gave it back. */
		| { view: 'mine-released'; releaserName: string }
		/** A friend's slot I can claim. */
		| { view: 'open' }
		/** A friend's slot I hold. `opened` and `others` as on `mine-claimed`. */
		| { view: 'claimed-by-me'; opened: boolean; others: Joiner[] }
		/** A friend's catch-up with `claimerName` that I joined. `others` are the other joiners. */
		| { view: 'joined'; claimerName: string; others: Joiner[] }
		/**
		 * A catch-up between two friends of mine that I may join. `others` are the joiners who are
		 * my friends; `moreCount` is how many more have joined, whom I do not know.
		 */
		| { view: 'joinable'; claimerName: string; others: Joiner[]; moreCount: number }
		/** A friend's slot someone else holds. Who is not said. */
		| { view: 'taken' }
		/** A friend's slot I was on the call of (as its claimer or a joiner), which they then cancelled. */
		| { view: 'cancelled-on-me' }
	);

export type SlotView = FeedRow['view'];

/** How to reach another person on a call. `phone` may be missing; `reachNote` is always `null`. */
export type Contact = { phone: string | null; reachNote: string | null };

/** Someone else on the call. `contact` is theirs only when they are the viewer's friend. */
export type PersonOnCall = { name: string; contact: Contact | null };

/**
 * A `FeedRow` for the slot's own page. The views of the people on a call also carry how to reach
 * the others:
 * - `mine-claimed`: `contact` is the claimer's;
 * - `claimed-by-me`: `contact` is the owner's;
 * - `joined`: `contact` is the owner's, `claimerContact` the claimer's if they are my friend;
 * - `others` (the joiners but me) each with their own, again only for my friends.
 * `joinable` carries no contact details: its viewer is not on the call.
 */
export type SlotDetail = SlotCore &
	(
		| { view: 'mine-open' }
		| {
				view: 'mine-claimed';
				claimerName: string;
				contact: Contact;
				opened: boolean;
				others: PersonOnCall[];
		  }
		| { view: 'mine-released'; releaserName: string }
		| { view: 'open' }
		| { view: 'claimed-by-me'; contact: Contact; opened: boolean; others: PersonOnCall[] }
		| {
				view: 'joined';
				claimerName: string;
				contact: Contact;
				claimerContact: Contact | null;
				others: PersonOnCall[];
		  }
		| { view: 'joinable'; claimerName: string; others: Joiner[]; moreCount: number }
		| { view: 'taken' }
		| { view: 'cancelled-on-me' }
	);

const owner = alias(users, 'owner');
const claimer = alias(users, 'claimer');
const releaser = alias(users, 'releaser');

/**
 * Slots that `viewerId` may see (`seenBy`), have not ended and match `where`, with the names
 * `classify` may hand out.
 */
function liveSlots(db: Db, viewerId: string, where: SQL | undefined, now: number) {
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
			openedAt: slots.openedAt,
			ownerName: owner.displayName,
			claimerName: claimer.displayName,
			releaserName: releaser.displayName
		})
		.from(slots)
		.innerJoin(owner, eq(owner.id, slots.ownerId))
		.leftJoin(claimer, eq(claimer.id, slots.claimedBy))
		.leftJoin(releaser, eq(releaser.id, slots.releasedBy))
		.where(and(gt(slots.endsAt, now), seenBy(db, viewerId), where))
		.orderBy(asc(slots.startsAt), asc(slots.id));
}

type LiveSlot = ReturnType<ReturnType<typeof liveSlots>['all']>[number];
type JoinerRow = { userId: string; name: string };

/**
 * The joiners `classify` needs for `row`, in the order they joined. A slot has joiners only while
 * it is opened (and keeps them, with `opened_at`, when it is cancelled), so a slot that was never
 * opened costs no query.
 */
function joinersFor(db: Db, row: LiveSlot): JoinerRow[] {
	return row.openedAt === null ? [] : joinersOf(db, row.id);
}

/**
 * The row as `viewerId` may see it, or `null` when they may not see it at all. The result is
 * built field by field, so nothing else on the row can leave with it. `isFriendOfViewer` answers
 * for any other person's id; `joiners` are the slot's joiners (see `joinersFor`).
 */
function classify(
	row: LiveSlot,
	viewerId: string,
	isFriendOfViewer: (userId: string) => boolean,
	joiners: JoinerRow[]
): FeedRow | null {
	const core: SlotCore = {
		id: row.id,
		ownerName: row.ownerName,
		startsAt: row.startsAt,
		endsAt: row.endsAt,
		note: row.note
	};
	const opened = row.openedAt !== null;
	const named = (people: JoinerRow[]): Joiner[] => people.map(({ name }) => ({ name }));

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
			return {
				...core,
				view: 'mine-claimed',
				claimerName: row.claimerName,
				opened,
				others: named(joiners)
			};
		}
		// Two cases end here, both gone for the owner too: a cancelled slot, and a claimed slot
		// whose claimer no longer exists or is no longer the owner's friend.
		return null;
	}

	if (!isFriendOfViewer(row.ownerId)) return null;
	if (row.status === 'open') return { ...core, view: 'open' };

	const joinedByViewer = joiners.some((joiner) => joiner.userId === viewerId);
	if (row.status === 'cancelled') {
		return row.claimedBy === viewerId || joinedByViewer
			? { ...core, view: 'cancelled-on-me' }
			: null;
	}

	if (row.claimedBy === viewerId) {
		return { ...core, view: 'claimed-by-me', opened, others: named(joiners) };
	}
	// From here on the claimer's name is wanted. Without one (their account is gone) the slot
	// is plain `taken`, to a joiner as well.
	if (row.claimedBy === null || row.claimerName === null) return { ...core, view: 'taken' };
	if (joinedByViewer) {
		return {
			...core,
			view: 'joined',
			claimerName: row.claimerName,
			others: named(joiners.filter((joiner) => joiner.userId !== viewerId))
		};
	}
	// A mutual friend may join while there is a seat. They are told who claimed (their friend),
	// which joiners they know, and only a number for the rest.
	if (opened && isFriendOfViewer(row.claimedBy) && hasFreeSeat(joiners.length)) {
		const known = joiners.filter((joiner) => isFriendOfViewer(joiner.userId));
		return {
			...core,
			view: 'joinable',
			claimerName: row.claimerName,
			others: named(known),
			moreCount: joiners.length - known.length
		};
	}
	// Everyone else among the owner's friends, whatever the catch-up has become: not opened,
	// opened to friends of both (which this viewer is not), or full.
	return { ...core, view: 'taken' };
}

/**
 * The home screen's slots for `viewerId`, earliest start first: their own and their friends'
 * slots that are open or claimed and have not ended, plus slots a friend cancelled while the
 * viewer was on their call (until those would have ended). Nothing that ended, and no counts of
 * anything but joiners the viewer may not be told the names of.
 */
export function listFeed(db: Db, viewerId: string, now: number): FeedRow[] {
	const friendIds = new Set(listFriends(db, viewerId).map((friend) => friend.id));
	return liveSlots(db, viewerId, undefined, now)
		.all()
		.flatMap(
			(row) => classify(row, viewerId, (userId) => friendIds.has(userId), joinersFor(db, row)) ?? []
		);
}

/**
 * A phone number is the only contact detail there is now. `reachNote` stays in the shape and is
 * always `null`: the notes people once wrote are still stored, but nobody can see or change
 * theirs any more, so none leaves the server.
 */
function contactOf(db: Db, userId: string | null): Contact {
	const person =
		userId === null
			? undefined
			: db.select({ phone: users.phone }).from(users).where(eq(users.id, userId)).get();
	return { phone: person?.phone ?? null, reachNote: null };
}

/**
 * One slot under the same rules as the feed, or `null` when `viewerId` may not see it: it does
 * not exist, has ended, belongs to someone who is not their friend, is for friends that do not
 * include them, or was cancelled and they were not on its call. The caller cannot tell these
 * apart, and should not.
 */
export function getSlotForViewer(
	db: Db,
	slotId: string,
	viewerId: string,
	now: number
): SlotDetail | null {
	const row = liveSlots(db, viewerId, eq(slots.id, slotId), now).get();
	if (!row) return null;
	const isFriendOfViewer = (userId: string) => areFriends(db, viewerId, userId);
	const joiners = joinersFor(db, row);
	const seen = classify(row, viewerId, isFriendOfViewer, joiners);
	if (!seen) return null;
	if (seen.view !== 'mine-claimed' && seen.view !== 'claimed-by-me' && seen.view !== 'joined') {
		return seen;
	}

	// The viewer is on the call. Every name on it is theirs to see (`classify` put them on the
	// row); how to reach someone is added here, for their friends only.
	const contactIfFriend = (userId: string | null) =>
		userId !== null && isFriendOfViewer(userId) ? contactOf(db, userId) : null;
	const others: PersonOnCall[] = joiners
		.filter((joiner) => joiner.userId !== viewerId)
		.map((joiner) => ({ name: joiner.name, contact: contactIfFriend(joiner.userId) }));
	// `classify` showed the owner this view only with the claimer as a friend, and the other two
	// only with the owner as one.
	if (seen.view === 'mine-claimed') {
		return { ...seen, contact: contactOf(db, row.claimedBy), others };
	}
	if (seen.view === 'claimed-by-me')
		return { ...seen, contact: contactOf(db, row.ownerId), others };
	return {
		...seen,
		contact: contactOf(db, row.ownerId),
		claimerContact: contactIfFriend(row.claimedBy),
		others
	};
}
