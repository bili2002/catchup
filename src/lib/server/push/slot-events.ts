// Who is told what when a slot changes.
//
// Every recipient is decided by the slot rules at the moment of sending: the slot is read through
// `getSlotForViewer` for that one person, and the notification is written from what came back.
// Someone who may not see the slot gets nothing, and a notification holds nothing its reader
// could not read on the slot's page. The `slots` table is read here only to learn whom to ask
// about (the owner, the claimer), which no view gives away.
//
// Nobody is told about what they did themselves.

import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { PushPayload } from '#lib/push/payload.ts';
import type { Db } from '#lib/server/db/open.ts';
import {
	pushSubscriptions,
	sessions,
	slots,
	users,
	type PushSubscription
} from '#lib/server/db/schema.ts';
import { listFriends } from '#lib/server/friends/index.ts';
import {
	cancelledMessage,
	claimedMessage,
	postedMessage,
	releasedMessage,
	type RecipientZone
} from '#lib/server/push/messages.ts';
import { deliver, type Sender } from '#lib/server/push/send.ts';
import { allow } from '#lib/server/rate-limit.ts';
import { getSlotForViewer, type SlotDetail } from '#lib/server/slots/index.ts';
import { isValidTimeZone } from '#lib/time.ts';

const HOUR_MS = 60 * 60 * 1000;

/**
 * THE CAP ON "A FRIEND IS FREE". Nothing limits how often a person posts, and being buzzed too
 * often is what makes people switch notifications off for good. So: at most this many posts per
 * poster push their friends ...
 */
export const POSTED_PUSH_LIMIT = 2;
/**
 * ... in a window this long. A post over the cap is in the feed like any other; it just rings
 * nobody, and its poster is not told. The count is `allow()`'s: a fixed window that starts at the
 * poster's first counted post (not a rolling one), kept in memory (a restart forgets it, which
 * errs toward sending). A post that would ring nobody is not counted.
 */
export const POSTED_PUSH_WINDOW_MS = 6 * HOUR_MS;

/** The shortest time a push service is asked to keep a message: a slot may end any minute. */
const MIN_TTL_SECONDS = 60;

type Kind = 'posted' | 'claimed' | 'released' | 'cancelled';
type Target = { row: PushSubscription; payload: PushPayload };

/** What the notify hooks need of a slot beyond what any one viewer may see. */
function partiesOf(db: Db, slotId: string) {
	return db
		.select({ ownerId: slots.ownerId, claimedBy: slots.claimedBy, releasedBy: slots.releasedBy })
		.from(slots)
		.where(eq(slots.id, slotId))
		.get();
}

/**
 * The push service's `Topic` for a slot: messages with the same topic replace each other while
 * they wait there. It travels in clear to Google, Apple or Mozilla, so it is a hash of the slot's
 * id and not the id itself (which is also the slot's address). 32 base64url characters, the most
 * a topic may have.
 */
export function topicFor(slotId: string): string {
	return createHash('sha256').update(slotId).digest('base64url').slice(0, 32);
}

/**
 * One message per browser of `recipientId` that has the switch for `kind` on and whose session
 * is still signed in, written in the recipient's stored time zone (or marked as UTC when they
 * have none).
 */
function targetsFor(
	db: Db,
	recipientId: string,
	kind: Kind,
	write: (tz: RecipientZone) => PushPayload
): Target[] {
	const wanted =
		kind === 'posted' ? pushSubscriptions.notifyNewSlots : pushSubscriptions.notifyActivity;
	const rows = db
		.select({ row: pushSubscriptions, tz: users.tz })
		.from(pushSubscriptions)
		.innerJoin(sessions, eq(sessions.id, pushSubscriptions.sessionId))
		.innerJoin(users, eq(users.id, pushSubscriptions.userId))
		.where(
			and(eq(pushSubscriptions.userId, recipientId), eq(wanted, true), isNull(sessions.revokedAt))
		)
		.all();
	return rows.map(({ row, tz }) => ({
		row,
		payload: write(tz !== null && isValidTimeZone(tz) ? tz : null)
	}));
}

/**
 * Sends every message and waits for all of them. One browser's failure never stops the others;
 * `deliver` logs and records each. A message waits at the push service until the slot ends, and
 * replaces an earlier one about the same slot that is still waiting there.
 */
async function sendAll(
	db: Db,
	sender: Sender,
	kind: Kind,
	slot: SlotDetail,
	targets: Target[],
	now: number
): Promise<void> {
	const options = {
		label: kind,
		ttlSeconds: Math.max(MIN_TTL_SECONDS, Math.ceil((slot.endsAt - now) / 1000)),
		topic: topicFor(slot.id)
	};
	const outcomes = await Promise.allSettled(
		targets.map(({ row, payload }) => deliver(db, sender, row, payload, options, now))
	);
	for (const outcome of outcomes) {
		// A send that failed is a `Delivery`, already logged. This is something else breaking.
		if (outcome.status === 'rejected') console.error(`[push] ${kind}:`, outcome.reason);
	}
}

/**
 * A slot was posted: tells each friend of its owner who can see it as open and has "A friend is
 * free" on. The poster's cap (`POSTED_PUSH_LIMIT`) is spent only when somebody would be told.
 */
export async function announcePosted(
	db: Db,
	sender: Sender,
	slotId: string,
	now: number
): Promise<void> {
	const parties = partiesOf(db, slotId);
	if (!parties) return;

	let seenByAFriend: SlotDetail | null = null;
	const targets: Target[] = [];
	for (const friend of listFriends(db, parties.ownerId)) {
		const seen = getSlotForViewer(db, slotId, friend.id, now);
		if (seen?.view !== 'open') continue;
		seenByAFriend = seen;
		targets.push(...targetsFor(db, friend.id, 'posted', (tz) => postedMessage(seen, tz, now)));
	}
	if (!seenByAFriend || targets.length === 0) return;
	if (!allow(`push-posted:${parties.ownerId}`, POSTED_PUSH_LIMIT, POSTED_PUSH_WINDOW_MS, now)) {
		return;
	}
	await sendAll(db, sender, 'posted', seenByAFriend, targets, now);
}

/** A friend claimed the slot: tells its owner, if they have "Activity" on. */
export async function announceClaimed(
	db: Db,
	sender: Sender,
	slotId: string,
	now: number
): Promise<void> {
	const parties = partiesOf(db, slotId);
	if (!parties) return;
	const seen = getSlotForViewer(db, slotId, parties.ownerId, now);
	if (seen?.view !== 'mine-claimed') return;
	const targets = targetsFor(db, parties.ownerId, 'claimed', (tz) => claimedMessage(seen, tz, now));
	await sendAll(db, sender, 'claimed', seen, targets, now);
}

/**
 * `byUserId` gave the slot back: tells its owner. Nothing is sent if the slot has moved on since
 * (claimed again, cancelled) or the owner may no longer be told who it was.
 */
export async function announceReleased(
	db: Db,
	sender: Sender,
	slotId: string,
	byUserId: string,
	now: number
): Promise<void> {
	const parties = partiesOf(db, slotId);
	if (!parties || parties.releasedBy !== byUserId || parties.ownerId === byUserId) return;
	const seen = getSlotForViewer(db, slotId, parties.ownerId, now);
	if (seen?.view !== 'mine-released') return;
	const targets = targetsFor(db, parties.ownerId, 'released', (tz) =>
		releasedMessage(seen, tz, now)
	);
	await sendAll(db, sender, 'released', seen, targets, now);
}

/** The owner cancelled a slot `previousClaimerId` had claimed: tells that friend. */
export async function announceCancelled(
	db: Db,
	sender: Sender,
	slotId: string,
	previousClaimerId: string | null,
	now: number
): Promise<void> {
	if (previousClaimerId === null) return;
	const parties = partiesOf(db, slotId);
	if (!parties || parties.ownerId === previousClaimerId) return;
	const seen = getSlotForViewer(db, slotId, previousClaimerId, now);
	if (seen?.view !== 'cancelled-on-me') return;
	const targets = targetsFor(db, previousClaimerId, 'cancelled', (tz) =>
		cancelledMessage(seen, tz, now)
	);
	await sendAll(db, sender, 'cancelled', seen, targets, now);
}
