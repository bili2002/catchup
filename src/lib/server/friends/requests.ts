// Friend requests: a person types someone's username, and the two become friends once the other
// accepts. Nothing is shared before that: a request gives the recipient the sender's name and
// username, and the sender nothing but what they typed.
//
// Nothing here may look like rejection. A declined request stays "Requested" for its sender (the
// row keeps a `declined_at` and leaves only the recipient's list), and a recipient with more
// requests than they are shown still has every one stored.

import { and, asc, count, eq, isNull, or, sql } from 'drizzle-orm';
import {
	isUsernameShaped,
	normaliseUsername,
	USERNAME_MAX_TYPED
} from '#lib/server/accounts/usernames.ts';
import type { Db } from '#lib/server/db/open.ts';
import { friendRequests, users } from '#lib/server/db/schema.ts';
import { addFriendship, areFriends } from '#lib/server/friends/index.ts';
import { allow } from '#lib/server/rate-limit.ts';
import { err, ok, type Result } from '#lib/server/result.ts';

/**
 * How many usernames one person may look up (every Add, found or not) in a window. Kept in
 * memory (`allow`, key `friend-lookup:<userId>`): it slows down finding out who has an account.
 */
export const LOOKUP_LIMIT = 10;
export const LOOKUP_WINDOW_MS = 60 * 60 * 1000;
/** The most requests one person may have waiting, declined ones included (they still show). */
export const OUTGOING_LIMIT = 20;
/**
 * The most requests a recipient is shown, oldest first. Later ones are stored all the same (each
 * sender has at most `OUTGOING_LIMIT`), are not rung about, and show once older ones are gone.
 */
export const INCOMING_SHOWN = 50;

export const REQUEST_SENT = 'Request sent';
export const NOW_FRIENDS = "You're now friends";

export type SendErrorCode =
	| 'no_one'
	| 'self'
	| 'already_friends'
	| 'too_many_lookups'
	| 'too_many_pending';

export type SendOutcome =
	/** Stored, or already was. `notify`: newly stored and among what the recipient is shown. */
	| { kind: 'sent'; toId: string; notify: boolean }
	/** They had already asked: the two are friends now. */
	| { kind: 'friends'; withId: string };

/** A request as its recipient sees it: who asked, nothing more. */
export type IncomingRequest = { fromId: string; displayName: string; username: string | null };
/** A request as its sender sees it: what they typed (normalised), nothing of the person. */
export type OutgoingRequest = { username: string };

function noOne() {
	return err('no_one', 'No one has that username');
}

function between(fromId: string, toId: string) {
	return and(eq(friendRequests.fromId, fromId), eq(friendRequests.toId, toId));
}

function eitherWay(a: string, b: string) {
	return or(between(a, b), between(b, a));
}

/** The id of the person whose username this is, from what was typed, or null. */
function findByUsername(db: Db, typed: string): string | null {
	if (typed.length > USERNAME_MAX_TYPED) return null;
	const username = normaliseUsername(typed);
	if (!isUsernameShaped(username)) return null;
	return (
		db.select({ id: users.id }).from(users).where(eq(users.username, username)).get()?.id ?? null
	);
}

/** The requests `toId` is shown, with who sent each: not declined, oldest first, at most `INCOMING_SHOWN`. */
function shownIncoming(db: Db, toId: string): IncomingRequest[] {
	return db
		.select({ fromId: users.id, displayName: users.displayName, username: users.username })
		.from(friendRequests)
		.innerJoin(users, eq(users.id, friendRequests.fromId))
		.where(and(eq(friendRequests.toId, toId), isNull(friendRequests.declinedAt)))
		.orderBy(asc(friendRequests.createdAt), sql`${friendRequests}.rowid`)
		.limit(INCOMING_SHOWN)
		.all();
}

function waitingFor(db: Db, toId: string): number {
	return db
		.select({ n: count() })
		.from(friendRequests)
		.where(and(eq(friendRequests.toId, toId), isNull(friendRequests.declinedAt)))
		.get()!.n;
}

/**
 * `fromId` asks to be friends with whoever has the username in `typed`. In order:
 * - nothing typed → `no_one`, not counted;
 * - more than `LOOKUP_LIMIT` lookups in the window → `too_many_lookups` (every other Add counts);
 * - nobody has it (or it cannot be a username) → `no_one`; their own → `self`;
 * - already friends → `already_friends`;
 * - they had asked first (declined by `fromId` or not) → both requests go and the two are friends;
 * - asked before → `sent` again, nothing changes;
 * - `OUTGOING_LIMIT` waiting already → `too_many_pending`;
 * - else stored → `sent`.
 * One `immediate` transaction from the lookup on: two people asking each other at the same moment
 * end as friends, never as two requests.
 */
export function sendRequest(
	db: Db,
	fromId: string,
	typed: string,
	now: number
): Result<SendOutcome, SendErrorCode> {
	if (typed.trim() === '') return noOne();
	if (!allow(`friend-lookup:${fromId}`, LOOKUP_LIMIT, LOOKUP_WINDOW_MS, now)) {
		return err('too_many_lookups', 'Too many tries. Try again later');
	}
	return db.transaction(
		(): Result<SendOutcome, SendErrorCode> => {
			const toId = findByUsername(db, typed);
			if (toId === null) return noOne();
			if (toId === fromId) return err('self', "That's you");
			if (areFriends(db, fromId, toId)) return err('already_friends', "You're already friends");

			const theirs = db
				.select({ found: sql<number>`1` })
				.from(friendRequests)
				.where(between(toId, fromId))
				.get();
			if (theirs) {
				db.delete(friendRequests).where(eitherWay(fromId, toId)).run();
				addFriendship(db, fromId, toId, now);
				return ok({ kind: 'friends', withId: toId });
			}

			const mine = db
				.select({ found: sql<number>`1` })
				.from(friendRequests)
				.where(between(fromId, toId))
				.get();
			if (mine) return ok({ kind: 'sent', toId, notify: false });

			const waiting = db
				.select({ n: count() })
				.from(friendRequests)
				.where(eq(friendRequests.fromId, fromId))
				.get()!.n;
			if (waiting >= OUTGOING_LIMIT) {
				return err('too_many_pending', 'Cancel a request to send another');
			}

			const shown = waitingFor(db, toId) < INCOMING_SHOWN;
			db.insert(friendRequests).values({ fromId, toId, createdAt: now }).run();
			return ok({ kind: 'sent', toId, notify: shown });
		},
		{ behavior: 'immediate' }
	);
}

/**
 * What a person sees of requests: those they are asked (`incoming`, as `shownIncoming`) with each
 * sender's name and username, and those they sent (`outgoing`, declined ones included, oldest
 * first) as the username they typed. Never an id of somebody they asked.
 */
export function listRequests(
	db: Db,
	userId: string
): { incoming: IncomingRequest[]; outgoing: OutgoingRequest[] } {
	const incoming = shownIncoming(db, userId);
	const outgoing = db
		.select({ username: users.username })
		.from(friendRequests)
		.innerJoin(users, eq(users.id, friendRequests.toId))
		.where(eq(friendRequests.fromId, userId))
		.orderBy(asc(friendRequests.createdAt), sql`${friendRequests}.rowid`)
		.all()
		// Found by username, which never changes: always there.
		.flatMap(({ username }) => (username === null ? [] : [{ username }]));
	return { incoming, outgoing };
}

/** Whether `fromId`'s request to `toId` is waiting and among those `toId` is shown. */
export function isRequestShown(db: Db, fromId: string, toId: string): boolean {
	return shownIncoming(db, toId).some((row) => row.fromId === fromId);
}

/**
 * `userId` accepts `fromId`'s request: both directions go and the two become friends through
 * `addFriendship`, the function an invite link uses. True if this made them friends; false when
 * there was no such request waiting (cancelled, declined, or accepted already).
 */
export function acceptRequest(db: Db, userId: string, fromId: string, now: number): boolean {
	return db.transaction(
		() => {
			const taken = db
				.delete(friendRequests)
				.where(and(between(fromId, userId), isNull(friendRequests.declinedAt)))
				.run().changes;
			if (taken !== 1) return false;
			db.delete(friendRequests).where(between(userId, fromId)).run();
			return addFriendship(db, userId, fromId, now);
		},
		{ behavior: 'immediate' }
	);
}

/**
 * `userId` declines `fromId`'s request: it leaves their list and nothing else changes. Its sender
 * is not told and still sees "Requested"; asking again changes nothing.
 */
export function declineRequest(db: Db, userId: string, fromId: string, now: number): void {
	db.update(friendRequests)
		.set({ declinedAt: now })
		.where(and(between(fromId, userId), isNull(friendRequests.declinedAt)))
		.run();
}

/** `userId` takes back their request to the person with `username`. Nothing if there is none. */
export function cancelRequest(db: Db, userId: string, username: string): void {
	const toId = findByUsername(db, username);
	if (toId !== null) db.delete(friendRequests).where(between(userId, toId)).run();
}
