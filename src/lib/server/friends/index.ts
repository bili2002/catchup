import { and, eq, gt, or, sql } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import { friendRequests, friendships, slots, users } from '#lib/server/db/schema.ts';
import { unseatJoiner, vacateClaim } from '#lib/server/slots/seats.ts';

/** What one friend may know about another. Never the phone number or reach note. */
export type Friend = {
	id: string;
	displayName: string;
	/** What they sign in with: a friend may see it, to tell them when they forget. Null if none. */
	username: string | null;
	tz: string | null;
	/** When the two became friends. */
	since: number;
};

/** A friendship is stored once, smaller id first. */
function pair(a: string, b: string): { userA: string; userB: string } {
	return a < b ? { userA: a, userB: b } : { userA: b, userB: a };
}

function isPair(a: string, b: string) {
	const { userA, userB } = pair(a, b);
	return and(eq(friendships.userA, userA), eq(friendships.userB, userB));
}

/** True when the two people are connected. Nobody is their own friend. */
export function areFriends(db: Db, a: string, b: string): boolean {
	if (a === b) return false;
	const row = db
		.select({ found: sql<number>`1` })
		.from(friendships)
		.where(isPair(a, b))
		.get();
	return row !== undefined;
}

/** Names in alphabetical order whatever the script, ignoring case and accents. */
const byName = new Intl.Collator('en', { sensitivity: 'base' });

/** A person's friends, by name. */
export function listFriends(db: Db, userId: string): Friend[] {
	const friends = db
		.select({
			id: users.id,
			displayName: users.displayName,
			username: users.username,
			tz: users.tz,
			since: friendships.createdAt
		})
		.from(friendships)
		.innerJoin(
			users,
			or(
				and(eq(friendships.userA, userId), eq(users.id, friendships.userB)),
				and(eq(friendships.userB, userId), eq(users.id, friendships.userA))
			)
		)
		.all();
	// Sorted here, not in SQL: SQLite's lower() and its collations only know A–Z.
	return friends.sort(
		(a, b) => byName.compare(a.displayName, b.displayName) || (a.id < b.id ? -1 : 1)
	);
}

/** Any friend request between the two, either way. */
function requestsBetween(a: string, b: string) {
	return or(
		and(eq(friendRequests.fromId, a), eq(friendRequests.toId, b)),
		and(eq(friendRequests.fromId, b), eq(friendRequests.toId, a))
	);
}

/**
 * Connects two people, and clears any friend request between them, either way: whichever way
 * they connect (a request accepted, an invite link, a shared slot), nothing is left asking.
 * Returns true if this call made them friends, false if they already were or if `a` and `b` are
 * the same person. Its own `immediate` transaction; inside a caller's, which must then be
 * `immediate` too, it is a savepoint of that one.
 */
export function addFriendship(db: Db, a: string, b: string, now: number): boolean {
	if (a === b) return false;
	return db.transaction(
		(tx) => {
			tx.delete(friendRequests).where(requestsBetween(a, b)).run();
			const result = tx
				.insert(friendships)
				.values({ ...pair(a, b), createdAt: now })
				.onConflictDoNothing()
				.run();
			return result.changes === 1;
		},
		{ behavior: 'immediate' }
	);
}

/**
 * Disconnects two people and, in the same transaction, takes each of them off the other's
 * catch-ups that are claimed and have not ended:
 * - where one had claimed the other's slot, the claim is vacated (`vacateClaim`): the earliest
 *   joiner takes their place, or with no joiners the slot is open again for the owner's other
 *   friends, claimer cleared and nobody named as having given it back;
 * - where one had joined the other's slot, their seat goes.
 * When they were friends, any friend request between the two goes too (there should be none:
 * `addFriendship` clears them). Nobody is told. Returns true if they were friends.
 */
export function removeFriendship(db: Db, a: string, b: string, now: number): boolean {
	if (a === b) return false;
	return db.transaction(
		(tx) => {
			const removed = tx.delete(friendships).where(isPair(a, b)).run().changes === 1;
			// Only between friends: for anybody else this would be a decline the sender can see.
			if (removed) tx.delete(friendRequests).where(requestsBetween(a, b)).run();
			for (const [ownerId, otherId] of [
				[a, b],
				[b, a]
			]) {
				const live = tx
					.select({ id: slots.id, claimedBy: slots.claimedBy })
					.from(slots)
					.where(
						and(eq(slots.ownerId, ownerId), eq(slots.status, 'claimed'), gt(slots.endsAt, now))
					)
					.all();
				for (const slot of live) {
					if (slot.claimedBy === otherId) vacateClaim(tx, slot.id, now);
					else unseatJoiner(tx, slot.id, otherId);
				}
			}
			return removed;
		},
		{ behavior: 'immediate' }
	);
}
