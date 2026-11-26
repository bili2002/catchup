import { and, eq, gt, or, sql } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import { friendships, slots, users } from '#lib/server/db/schema.ts';

/** What one friend may know about another. Never the phone number or reach note. */
export type Friend = {
	id: string;
	displayName: string;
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

/**
 * Connects two people. Returns true if this call made them friends, false if they already were
 * or if `a` and `b` are the same person.
 */
export function addFriendship(db: Db, a: string, b: string, now: number): boolean {
	if (a === b) return false;
	const result = db
		.insert(friendships)
		.values({ ...pair(a, b), createdAt: now })
		.onConflictDoNothing()
		.run();
	return result.changes === 1;
}

/**
 * Disconnects two people and, in the same transaction, reopens any claimed slot between them that
 * has not ended yet (back to `open`, claimer cleared), so the owner's other friends can take it.
 * Returns true if they were friends.
 */
export function removeFriendship(db: Db, a: string, b: string, now: number): boolean {
	if (a === b) return false;
	return db.transaction((tx) => {
		const removed = tx.delete(friendships).where(isPair(a, b)).run().changes === 1;
		tx.update(slots)
			.set({ status: 'open', claimedBy: null, claimedAt: null })
			.where(
				and(
					eq(slots.status, 'claimed'),
					gt(slots.endsAt, now),
					or(
						and(eq(slots.ownerId, a), eq(slots.claimedBy, b)),
						and(eq(slots.ownerId, b), eq(slots.claimedBy, a))
					)
				)
			)
			.run();
		return removed;
	});
}
