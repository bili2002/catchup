// Who may see a slot: THE one rule, `seenBy`. Every path that shows, claims, joins, chats on or
// tells anyone about a slot asks it, inside its own SQL statement or through `canSeeSlot`; no
// other code decides by friendship whether a person sees a slot (`audience-surface.spec.ts`
// holds that).
//
// A slot is seen by its owner, and by those of the owner's friends its audience is for:
// - `all`: every friend (also friends made after it was posted);
// - `only`: the friends listed in `slot_audience`;
// - `except`: every friend not listed there (also friends made after it was posted).
// A person who is not the owner's friend never sees it, whatever the list says: unfriending
// leaves the list as it was. Someone left out gets, from every path, what a non-friend gets.
//
// The list is written once, by `createSlot`, and read only here.

import { and, eq, exists, notExists, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import { friendships, slotAudience, slots, type SlotAudience } from '#lib/server/db/schema.ts';
import { listFriends } from '#lib/server/friends/index.ts';
import { err, ok, type Result } from '#lib/server/result.ts';

/** What a poster asked for: who the slot is for, and the friends `only`/`except` name. */
export type AudienceChoice = { mode: SlotAudience; userIds: readonly string[] };

/** The choice as stored: the friends named are the poster's friends, each once. */
export type SettledAudience = { mode: SlotAudience; userIds: string[] };

export type AudienceErrorCode = 'audience_empty' | 'audience_everyone';

/** Whether `viewerId` and the owner of the `slots` row in scope are friends. */
function friendOfOwner(db: Db, viewerId: string): SQL {
	return exists(
		db
			.select({ found: sql`1` })
			.from(friendships)
			.where(
				or(
					and(eq(friendships.userA, viewerId), eq(friendships.userB, slots.ownerId)),
					and(eq(friendships.userB, viewerId), eq(friendships.userA, slots.ownerId))
				)
			)
	);
}

/** Whether the `slots` row in scope lists `viewerId`. */
function listedOn(db: Db, viewerId: string) {
	return db
		.select({ found: sql`1` })
		.from(slotAudience)
		.where(and(eq(slotAudience.slotId, slots.id), eq(slotAudience.userId, viewerId)));
}

/**
 * THE visibility rule, as an SQL condition on the `slots` row in scope: true when `viewerId` may
 * see that slot at all (what they then see of it is `views.ts`'s business).
 */
export function seenBy(db: Db, viewerId: string): SQL {
	return or(
		eq(slots.ownerId, viewerId),
		and(
			friendOfOwner(db, viewerId),
			or(
				eq(slots.audience, 'all'),
				and(eq(slots.audience, 'only'), exists(listedOn(db, viewerId))),
				and(eq(slots.audience, 'except'), notExists(listedOn(db, viewerId)))
			)
		)
	)!;
}

/** `seenBy` for one slot: false also for a slot that does not exist. */
export function canSeeSlot(db: Db, slotId: string, viewerId: string): boolean {
	return (
		db
			.select({ found: sql`1` })
			.from(slots)
			.where(and(eq(slots.id, slotId), seenBy(db, viewerId)))
			.get() !== undefined
	);
}

/**
 * The choice as it will be stored, checked against `ownerId`'s friends as they are now: ids that
 * are not their friend are dropped, the rest kept once each. Refused when `only` names nobody
 * (`audience_empty`) or `except` names every friend (`audience_everyone`). `except` naming nobody
 * is `all`; `all`, and any mode that is not one of the three, names nobody and is `all`.
 */
export function settleAudience(
	db: Db,
	ownerId: string,
	choice: AudienceChoice
): Result<SettledAudience, AudienceErrorCode> {
	// Anything but the two that name people is all friends, whatever reached this function.
	if (choice.mode !== 'only' && choice.mode !== 'except') return ok({ mode: 'all', userIds: [] });
	const friendIds = listFriends(db, ownerId).map((friend) => friend.id);
	const wanted = new Set(choice.userIds);
	const userIds = friendIds.filter((id) => wanted.has(id));
	if (choice.mode === 'only') {
		if (userIds.length === 0) return err('audience_empty', 'Pick at least one friend');
		return ok({ mode: 'only', userIds });
	}
	if (userIds.length === 0) return ok({ mode: 'all', userIds: [] });
	if (userIds.length === friendIds.length) {
		return err('audience_everyone', 'Pick at least one friend to show it to');
	}
	return ok({ mode: 'except', userIds });
}

/** Writes the people a new slot's audience names. For `createSlot`, in its transaction. */
export function writeAudience(tx: Db, slotId: string, userIds: readonly string[]): void {
	if (userIds.length === 0) return;
	tx.insert(slotAudience)
		.values(userIds.map((userId) => ({ slotId, userId })))
		.run();
}

/** The audience of `ownerId`'s slot `slotId` as stored, or `null` when it is not theirs. */
function storedAudience(db: Db, slotId: string, ownerId: string): SettledAudience | null {
	const slot = db
		.select({ audience: slots.audience })
		.from(slots)
		.where(and(eq(slots.id, slotId), eq(slots.ownerId, ownerId)))
		.get();
	if (!slot) return null;
	const userIds = db
		.select({ userId: slotAudience.userId })
		.from(slotAudience)
		.where(eq(slotAudience.slotId, slotId))
		.all()
		.map((row) => row.userId);
	return { mode: slot.audience, userIds };
}

/**
 * True when `ownerId`'s slot `slotId` is for exactly the people `choice` would be for now: a
 * second tap on the same post. False for a choice that would be refused, and for a slot that is
 * not theirs.
 */
export function sameAudience(
	db: Db,
	slotId: string,
	ownerId: string,
	choice: AudienceChoice
): boolean {
	const stored = storedAudience(db, slotId, ownerId);
	const settled = settleAudience(db, ownerId, choice);
	if (!stored || !settled.ok || stored.mode !== settled.value.mode) return false;
	const named = new Set(stored.userIds);
	return (
		named.size === settled.value.userIds.length &&
		settled.value.userIds.every((id) => named.has(id))
	);
}

/**
 * The audience of `ownerId`'s own slot `slotId`, for its owner only (`null` for anybody else's
 * slot, or none): who it is for, and the people `only` shows it to or `except` keeps it from, by
 * name, among those who are still their friends (in the order of their friends list). Someone
 * who is no longer a friend is left out of `names`: they do not see the slot, whatever the list
 * says.
 */
export function audienceOf(
	db: Db,
	slotId: string,
	ownerId: string
): { mode: SlotAudience; names: string[] } | null {
	const stored = storedAudience(db, slotId, ownerId);
	if (!stored) return null;
	if (stored.mode === 'all') return { mode: 'all', names: [] };
	const named = new Set(stored.userIds);
	const names = listFriends(db, ownerId)
		.filter((friend) => named.has(friend.id))
		.map((friend) => friend.displayName);
	return { mode: stored.mode, names };
}
