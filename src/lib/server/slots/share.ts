// A slot shared into a chat: `/slots/<id>?via=<the sharer's invite token>`.
//
// Two rules, kept apart on purpose:
// - Whether the visitor is offered to join or connect depends on the token ALONE: `via` is some
//   person's current invite token, and the visitor is not yet their friend. `resolveShare` and
//   `connectByShare` read no slot. A slot that ended unclaimed is deleted within the hour while
//   a claimed one is kept, so an offer that depended on the row would tell a link holder, a day
//   later, whether anyone took the call. It is also exactly what that person's invite link
//   (`/join/<token>`) offers already.
// - Anything about the slot itself needs the slot to be the sharer's own: the link preview
//   (`sharePreview`, the one function here that reads a slot), and the slot page after
//   connecting, through the ordinary slot rules.
//
// Nothing here writes on a look: only `connectByShare`, called from a form post, changes anything.

import { and, eq, gt } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import { slots, users } from '#lib/server/db/schema.ts';
import { addFriendship, areFriends } from '#lib/server/friends/index.ts';
import { findUserByInviteToken } from '#lib/server/friends/invites.ts';

/** The join screen for the sharer's link, set to come back to the slot afterwards. */
export function sharedJoinPath(via: string, slotId: string): string {
	const next = `/slots/${encodeURIComponent(slotId)}`;
	return `/join/${encodeURIComponent(via)}?next=${encodeURIComponent(next)}`;
}

/** The slot a join screen's `next` leads to (see `sharedJoinPath`), or `null` for any other path. */
export function sharedSlotId(next: string): string | null {
	return /^\/slots\/([A-Za-z0-9_-]+)$/.exec(next)?.[1] ?? null;
}

export type ShareOutcome =
	/** Nothing to offer: do exactly what the slot page does without a `via`. */
	| { kind: 'page' }
	/** Signed out, with somebody's current invite link: on to that link's join screen, at `path`. */
	| { kind: 'join'; path: string }
	/** Signed in and not yet the sharer's friend: offer to connect, and show nothing of a slot. */
	| { kind: 'connect'; sharerName: string };

/**
 * What opening `/slots/<slotId>?via=<via>` leads to for `viewerId` (`null` when signed out).
 *
 * `via` counts only while it is a person's current invite token: a missing, mistyped or replaced
 * one gives `page`, as does the viewer's own token or one of a person they are already friends
 * with. The slot is not looked at: `slotId` only goes into the join screen's way back.
 */
export function resolveShare(
	db: Db,
	slotId: string,
	via: string | null,
	viewerId: string | null
): ShareOutcome {
	if (!via) return { kind: 'page' };
	const sharer = findUserByInviteToken(db, via);
	if (!sharer) return { kind: 'page' };
	if (viewerId === null) return { kind: 'join', path: sharedJoinPath(via, slotId) };
	if (viewerId === sharer.id || areFriends(db, viewerId, sharer.id)) return { kind: 'page' };
	return { kind: 'connect', sharerName: sharer.displayName };
}

/**
 * Makes `viewerId` and the person whose current invite token is `via` friends. True if this call
 * connected them; false if the token is nobody's (any more), their own, or a friend's already.
 */
export function connectByShare(db: Db, via: string, viewerId: string, now: number): boolean {
	const sharer = via ? findUserByInviteToken(db, via) : null;
	return sharer !== null && addFriendship(db, viewerId, sharer.id, now);
}

/** The card a chat app draws for a shared slot. No time: the reader's zone is not known there. */
export type SharePreview = { title: string; description: string };

/**
 * The preview for slot `slotId`, shared by `ownerId`: only while the slot is theirs, for all their
 * friends, open and not over. `null` for a claimed, cancelled, ended or missing slot, one for only
 * some friends (which offers no link to share) and another person's slot alike, so whoever holds
 * the link cannot tell which of those it is.
 */
export function sharePreview(
	db: Db,
	slotId: string | null,
	ownerId: string,
	now: number
): SharePreview | null {
	if (slotId === null) return null;
	const row = db
		.select({ ownerName: users.displayName, note: slots.note })
		.from(slots)
		.innerJoin(users, eq(users.id, slots.ownerId))
		.where(
			and(
				eq(slots.id, slotId),
				eq(slots.ownerId, ownerId),
				eq(slots.audience, 'all'),
				eq(slots.status, 'open'),
				gt(slots.endsAt, now)
			)
		)
		.get();
	if (!row) return null;
	return {
		title: `${row.ownerName} is free for a call`,
		description: row.note ? `Tap to grab it · “${row.note}”` : 'Tap to grab it'
	};
}
