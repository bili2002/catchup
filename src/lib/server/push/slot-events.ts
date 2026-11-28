// Who is told what when a slot changes.
//
// Every recipient is decided by the slot rules at the moment of sending: the slot is read through
// `getSlotForViewer` for that one person, and the notification is written from what came back.
// Someone who may not see the slot gets nothing, and a notification holds nothing its reader
// could not read on the slot's page. The `slots` table and the seats are read here only to learn
// whom to ask about (the owner, the claimer, the people on the call), which no view gives away.
//
// One name comes from no view: that of someone who has just left a call, whom no page names any
// more. It is told only to the people who were on the call with them (see `announceLeft`).
//
// Nobody is told about what they did themselves. Nobody is told that a call was closed to mutual
// friends again, or that two people stopped being friends: there is no hook for either.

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
	cantMakeItMessage,
	claimedMessage,
	joinableMessage,
	joinedMessage,
	openedMessage,
	postedMessage,
	promotedMessage,
	releasedMessage,
	type OnCall,
	type RecipientZone
} from '#lib/server/push/messages.ts';
import { deliver, type Sender } from '#lib/server/push/send.ts';
import { allow } from '#lib/server/rate-limit.ts';
import {
	getSlotForViewer,
	SLOT_MAX_AHEAD_MS,
	SLOT_MAX_MS,
	type SlotCore,
	type SlotDetail
} from '#lib/server/slots/index.ts';
import { joinersOf, peopleOnCall } from '#lib/server/slots/seats.ts';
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

/**
 * "ANA AND BOB ARE CATCHING UP" IS SAID ONCE. It is the one notification that reaches people who
 * did nothing, and closing a call and opening it again must not ring them a second time (nothing
 * on the slot remembers that it was open before). So the friends of both hear of it at most once
 * per slot and claimer: a later claimer of the same slot has other friends, who are told once too.
 * It is not one of the owner's `POSTED_PUSH_LIMIT`.
 *
 * The other of the two is told each time (it is their call that was opened), but at most
 * `OPENED_PAIR_PUSH_LIMIT` times, so opening and closing in a loop cannot ring a phone for ever.
 *
 * Both counts are `allow()`'s, in memory like the cap above, and are spent only when somebody
 * would be told. The window is the longest a slot can last from the moment it is posted, so a
 * count started at the first opening outlives its slot.
 */
export const OPENED_PUSH_WINDOW_MS = SLOT_MAX_AHEAD_MS + SLOT_MAX_MS;
export const OPENED_PAIR_PUSH_LIMIT = 3;

/** The shortest time a push service is asked to keep a message: a slot may end any minute. */
const MIN_TTL_SECONDS = 60;

/**
 * Which of a browser's two switches each kind of notification obeys. "A friend is free" is for
 * what invites someone to a call they are not on; "Activity" is for news of a call they are on.
 * A new kind does not compile until it is given one here.
 */
const SWITCH = {
	posted: 'notifyNewSlots',
	joinable: 'notifyNewSlots',
	claimed: 'notifyActivity',
	released: 'notifyActivity',
	cancelled: 'notifyActivity',
	opened: 'notifyActivity',
	joined: 'notifyActivity',
	left: 'notifyActivity'
} as const satisfies Record<string, 'notifyNewSlots' | 'notifyActivity'>;

type Kind = keyof typeof SWITCH;
type Target = { row: PushSubscription; payload: PushPayload };

function isOnCall(seen: SlotDetail | null): seen is OnCall {
	return seen?.view === 'mine-claimed' || seen?.view === 'claimed-by-me' || seen?.view === 'joined';
}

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
	const wanted = pushSubscriptions[SWITCH[kind]];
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
	slot: SlotCore,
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

/**
 * The owner cancelled a slot `previousClaimerId` had claimed and `joinerIds` had joined: tells
 * each of them who still sees it as cancelled on them.
 */
export async function announceCancelled(
	db: Db,
	sender: Sender,
	slotId: string,
	previousClaimerId: string | null,
	joinerIds: string[],
	now: number
): Promise<void> {
	const parties = partiesOf(db, slotId);
	if (!parties) return;

	let cancelled: SlotCore | null = null;
	const targets: Target[] = [];
	for (const personId of new Set([previousClaimerId, ...joinerIds])) {
		if (personId === null || personId === parties.ownerId) continue;
		const seen = getSlotForViewer(db, slotId, personId, now);
		if (seen?.view !== 'cancelled-on-me') continue;
		cancelled = seen;
		targets.push(...targetsFor(db, personId, 'cancelled', (tz) => cancelledMessage(seen, tz, now)));
	}
	if (cancelled) await sendAll(db, sender, 'cancelled', cancelled, targets, now);
}

/**
 * `byUserId`, the owner or the claimer, opened the call to the friends the two have in common.
 *
 * - The other of the two is told who did (their view names the opener: the claimer to the owner,
 *   the owner to the claimer), if the call is still open to them.
 * - Each friend of the owner whose view is `joinable` (a friend of the claimer too, not on the
 *   call, and a seat is free) is told they may join, on devices with "A friend is free" on. Their
 *   message names the owner and the claimer only. A friend of just one of the two gets nothing.
 *
 * How often: see `OPENED_PUSH_WINDOW_MS`.
 */
export async function announceOpened(
	db: Db,
	sender: Sender,
	slotId: string,
	byUserId: string,
	now: number
): Promise<void> {
	const parties = partiesOf(db, slotId);
	if (!parties || parties.claimedBy === null) return;
	const { ownerId, claimedBy } = parties;
	// Somebody who is neither of the two cannot have opened it: the call has changed hands since.
	if (byUserId !== ownerId && byUserId !== claimedBy) return;
	// Everything is decided before anything is sent: a send takes time, and the call can change.
	const sends: Promise<void>[] = [];

	const otherId = byUserId === ownerId ? claimedBy : ownerId;
	const theirs = getSlotForViewer(db, slotId, otherId, now);
	if ((theirs?.view === 'mine-claimed' || theirs?.view === 'claimed-by-me') && theirs.opened) {
		const openerName = theirs.view === 'mine-claimed' ? theirs.claimerName : theirs.ownerName;
		const targets = targetsFor(db, otherId, 'opened', (tz) =>
			openedMessage(theirs, openerName, tz, now)
		);
		const pair = `push-opened-pair:${slotId}:${claimedBy}`;
		if (targets.length > 0 && allow(pair, OPENED_PAIR_PUSH_LIMIT, OPENED_PUSH_WINDOW_MS, now)) {
			sends.push(sendAll(db, sender, 'opened', theirs, targets, now));
		}
	}

	let seenByAFriend: SlotCore | null = null;
	const targets: Target[] = [];
	for (const friend of listFriends(db, ownerId)) {
		if (friend.id === byUserId) continue;
		const seen = getSlotForViewer(db, slotId, friend.id, now);
		if (seen?.view !== 'joinable') continue;
		seenByAFriend = seen;
		targets.push(...targetsFor(db, friend.id, 'joinable', (tz) => joinableMessage(seen, tz, now)));
	}
	if (
		seenByAFriend &&
		targets.length > 0 &&
		allow(`push-opened:${slotId}:${claimedBy}`, 1, OPENED_PUSH_WINDOW_MS, now)
	) {
		sends.push(sendAll(db, sender, 'joinable', seenByAFriend, targets, now));
	}
	await Promise.all(sends);
}

/**
 * `joinerId` joined the call: tells everyone else on it. Each is told the name their own page now
 * lists among the others, and who starts the call (which changes with the first joiner). Nothing
 * is sent if that person is no longer a joiner by now. Nobody off the call is asked.
 */
export async function announceJoined(
	db: Db,
	sender: Sender,
	slotId: string,
	joinerId: string,
	now: number
): Promise<void> {
	const joiner = joinersOf(db, slotId).find((one) => one.userId === joinerId);
	if (!joiner) return;

	let call: SlotCore | null = null;
	const targets: Target[] = [];
	// Empty when the slot is not a call any more (cancelled, or open again).
	for (const person of peopleOnCall(db, slotId)) {
		if (person.userId === joinerId) continue;
		const seen = getSlotForViewer(db, slotId, person.userId, now);
		if (!isOnCall(seen) || !seen.others.some((other) => other.name === joiner.name)) continue;
		call = seen;
		targets.push(
			...targetsFor(db, person.userId, 'joined', (tz) => joinedMessage(seen, joiner.name, tz, now))
		);
	}
	if (call) await sendAll(db, sender, 'joined', call, targets, now);
}

/**
 * `leftId` went from a call that goes on without them, at `at`: a joiner left (`promotedId` is
 * `null`), or the claimer gave the slot back and `promotedId`, the first joiner, has their place.
 * Tells everyone still on the call who went and who starts the call now.
 *
 * The one who left is on nobody's page any more, so their name is read by id. It goes only to
 * people who were on the call with them, and so had it on their page: those whose seat began
 * before `at`. Someone who came on the call after that is told nothing. That they were on it is
 * the caller's word (the rule that took them off it): no row is kept of a seat that has gone.
 *
 * `promotedId`, if they are now alone on the call with the owner, is told that the call is
 * theirs to make. Nothing is sent if the one who left is back on the call by now, or if
 * `promotedId` no longer has the claimer's place.
 */
export async function announceLeft(
	db: Db,
	sender: Sender,
	slotId: string,
	event: { leftId: string; promotedId: string | null; at: number },
	now: number
): Promise<void> {
	const { leftId, promotedId, at } = event;
	const people = peopleOnCall(db, slotId);
	if (people.some((person) => person.userId === leftId)) return;
	if (
		promotedId !== null &&
		!people.some((person) => person.userId === promotedId && person.role === 'claimer')
	) {
		return;
	}
	const leaver = db
		.select({ name: users.displayName })
		.from(users)
		.where(eq(users.id, leftId))
		.get();
	if (!leaver) return;

	let call: SlotCore | null = null;
	const targets: Target[] = [];
	for (const person of people) {
		if (person.since >= at) continue;
		const seen = getSlotForViewer(db, slotId, person.userId, now);
		if (!isOnCall(seen)) continue;
		call = seen;
		const callsNow =
			person.userId === promotedId && seen.view === 'claimed-by-me' && seen.others.length === 0;
		targets.push(
			...targetsFor(db, person.userId, 'left', (tz) =>
				callsNow
					? promotedMessage(seen, leaver.name, tz, now)
					: cantMakeItMessage(seen, leaver.name, tz, now)
			)
		);
	}
	if (call) await sendAll(db, sender, 'left', call, targets, now);
}
