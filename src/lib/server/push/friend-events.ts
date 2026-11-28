// Who is told what about a friend request. Each event has one recipient, the other person, never
// the one who acted, and what makes it worth telling is checked again at the moment of sending:
// a request cancelled or declined meanwhile, or a friendship already undone, rings nobody.
//
// Both obey the "Activity" switch (`SWITCH` in `slot-events.ts`) and share a topic per person,
// so a phone that was off gets only the latest news about connecting with that person.

import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import { users } from '#lib/server/db/schema.ts';
import { areFriends } from '#lib/server/friends/index.ts';
import { isRequestShown } from '#lib/server/friends/requests.ts';
import { acceptedMessage, requestMessage } from '#lib/server/push/messages.ts';
import type { Sender } from '#lib/server/push/send.ts';
import { sendTo, targetsFor } from '#lib/server/push/slot-events.ts';
import { allow } from '#lib/server/rate-limit.ts';

/**
 * THE CAP ON REQUESTS. One sender rings one recipient about a request at most once in this long
 * (`push-request:<from>:<to>`, `allow()`'s count: in memory, spent only when the recipient would
 * be rung). Asking, cancelling and asking again rings them once.
 */
export const REQUEST_PUSH_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How long a push service keeps a request's message for a phone that is off. */
export const REQUEST_PUSH_TTL_SECONDS = 24 * 60 * 60;

/**
 * The push service's `Topic` for news about connecting with `personId`. A hash, for the reason
 * `topicFor` gives; never the same as a slot's or a chat's.
 */
export function requestTopicFor(personId: string): string {
	return createHash('sha256').update(`request:${personId}`).digest('base64url').slice(0, 32);
}

function nameOf(db: Db, userId: string): string | null {
	return (
		db
			.select({ displayName: users.displayName })
			.from(users)
			.where(eq(users.id, userId))
			.get()?.displayName ?? null
	);
}

/**
 * `fromId` asked `toId` to be friends: tells `toId`, if the request is still waiting and among
 * those they are shown, and they are not friends by now.
 */
export async function announceRequested(
	db: Db,
	sender: Sender,
	fromId: string,
	toId: string,
	now: number
): Promise<void> {
	if (fromId === toId || areFriends(db, fromId, toId) || !isRequestShown(db, fromId, toId)) return;
	const name = nameOf(db, fromId);
	if (name === null) return;
	const targets = targetsFor(db, toId, 'request', () => requestMessage(name, fromId));
	if (targets.length === 0) return;
	if (!allow(`push-request:${fromId}:${toId}`, 1, REQUEST_PUSH_WINDOW_MS, now)) return;
	await sendTo(
		db,
		sender,
		'request',
		targets,
		{ ttlSeconds: REQUEST_PUSH_TTL_SECONDS, topic: requestTopicFor(fromId) },
		now
	);
}

/**
 * `accepterId` accepted `requesterId`'s request (or asked them back): tells `requesterId`, if the
 * two are still friends. Not capped: only a request of the requester's own can lead here.
 */
export async function announceAccepted(
	db: Db,
	sender: Sender,
	accepterId: string,
	requesterId: string,
	now: number
): Promise<void> {
	if (!areFriends(db, accepterId, requesterId)) return;
	const name = nameOf(db, accepterId);
	if (name === null) return;
	const targets = targetsFor(db, requesterId, 'accepted', () => acceptedMessage(name, accepterId));
	await sendTo(
		db,
		sender,
		'accepted',
		targets,
		{ ttlSeconds: REQUEST_PUSH_TTL_SECONDS, topic: requestTopicFor(accepterId) },
		now
	);
}
