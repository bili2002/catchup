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
//
// A message in a call's chat is told here too (`announceChatMessage`), by the same rule and one
// more: the reader must be able to read that very message. It has a tag and a topic of its own.

import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { PushPayload } from '#lib/push/payload.ts';
import { listMessages } from '#lib/server/chat/index.ts';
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
	chatMessage,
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
import { allow, spent } from '#lib/server/rate-limit.ts';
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
 * often is what makes people switch notifications off for good. So: one friend is rung about at
 * most this many of one poster's posts ...
 */
export const POSTED_PUSH_LIMIT = 2;
/**
 * ... in a window this long (`push-posted:<poster>:<friend>`). A post over a friend's cap is in
 * their feed like any other; it just rings them no more, and its poster is not told. The count is
 * `allow()`'s: a fixed window that starts at the first post that rang that friend (not a rolling
 * one), kept in memory (a restart forgets it, which errs toward sending). It is spent only on a
 * friend the post does ring: one who may see the slot and has a browser to ring. So a slot that
 * is for other friends takes nothing from anyone it leaves out, and nobody's count says that
 * such a slot exists.
 */
export const POSTED_PUSH_WINDOW_MS = 6 * HOUR_MS;

/**
 * THE CAPS ON GROUP NEWS. All four are `allow()`'s counts, kept in memory like the cap above (a
 * restart forgets them, which errs toward sending), and each is spent only when somebody would
 * be told. What is over a cap still happens and is on everybody's page; it just rings nobody.
 *
 * "Ana and Bob are catching up" is the one notification that reaches people who did nothing:
 * - once per slot and claimer (`push-opened:<slot>:<claimer>`): closing a call and opening it
 *   again must not ring the friends of both a second time (nothing on the slot remembers that it
 *   was open before), while a later claimer of the same slot has other friends, told once too;
 * - one friend at most `OPENED_BY_OWNER_PUSH_LIMIT` times per owner in
 *   `OPENED_BY_OWNER_PUSH_WINDOW_MS` (`push-opened-by:<owner>:<friend>`), whatever the slots and
 *   whoever claimed them: two people cannot ring their friends by posting, claiming and opening
 *   one short slot after another. It is a count of its own, not one of `POSTED_PUSH_LIMIT`, and
 *   like it is spent only on a friend who is rung (so never by a call they may not see).
 *
 * News of a call for the people on it:
 * - the other of the two hears that it was opened at most `OPENED_PAIR_PUSH_LIMIT` times per
 *   slot and claimer (`push-opened-pair:<slot>:<claimer>`), whichever of them opens it;
 * - one person's joining and leaving is told at most `SEAT_PUSH_LIMIT` times per slot
 *   (`push-seat:<slot>:<person>`), so tapping Join and "Can't make it" in a loop cannot ring the
 *   call's phones for ever. A claimer giving their place to a joiner is not counted: nobody can
 *   do that twice on their own, and it changes who makes the call.
 *
 * `SLOT_PUSH_WINDOW_MS`, the window of the three per-slot counts, is the longest a slot can last
 * from the moment it is posted, so a count started at any moment of a slot's life outlives it.
 */
export const SLOT_PUSH_WINDOW_MS = SLOT_MAX_AHEAD_MS + SLOT_MAX_MS;
export const OPENED_BY_OWNER_PUSH_LIMIT = 3;
export const OPENED_BY_OWNER_PUSH_WINDOW_MS = 6 * HOUR_MS;
export const OPENED_PAIR_PUSH_LIMIT = 3;
export const SEAT_PUSH_LIMIT = 4;

/**
 * THE CAP ON CHAT MESSAGES. One person is rung about one call's chat at most once in this long
 * (`push-chat:<slot>:<person>`, `allow()`'s count like the others: in memory, a fixed window from
 * the message that rang them, spent only when they would be rung). Three quick lines from a
 * friend buzz a phone once; the rest are on the page, which asks again every few seconds.
 */
export const CHAT_PUSH_WINDOW_MS = 60 * 1000;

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
	left: 'notifyActivity',
	chat: 'notifyActivity',
	// A friend request and its acceptance (`push/friend-events.ts`).
	request: 'notifyActivity',
	accepted: 'notifyActivity'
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
 * The push service's `Topic` for a slot's chat: a chat message waiting there is replaced by a
 * later one of the same chat, and never replaces (or is replaced by) news of the slot itself,
 * which has `topicFor`. A hash for the reason given there.
 */
export function chatTopicFor(slotId: string): string {
	return createHash('sha256').update(`chat:${slotId}`).digest('base64url').slice(0, 32);
}

/**
 * One message per browser of `recipientId` that has the switch for `kind` on and whose session
 * is still signed in, written in the recipient's stored time zone (or marked as UTC when they
 * have none).
 */
export function targetsFor(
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

/** Who is to be told, and the slot as one of them sees it (`null` when none of them may). */
type Told = { slot: SlotCore | null; targets: Target[] };

/**
 * Asks the slot rules about each of `personIds` in turn, and collects one message per browser
 * for those `write` has something to say to: it is given the slot as that one person may see it,
 * and answers with their message (to be written in their zone) or `null` for nothing. Someone
 * who may not see the slot at all is never asked about.
 *
 * `admit`, when given, is that person's own cap: asked only about someone who would be rung (the
 * slot rules show them the slot, `write` has a message, and they have a browser for it), it
 * answers whether they may be, and spends their count if so. Nobody else's count is touched.
 */
function gather(
	db: Db,
	slotId: string,
	personIds: Iterable<string>,
	kind: Kind,
	now: number,
	write: (seen: SlotDetail, personId: string) => ((tz: RecipientZone) => PushPayload) | null,
	admit?: (personId: string) => boolean
): Told {
	const told: Told = { slot: null, targets: [] };
	for (const personId of personIds) {
		const seen = getSlotForViewer(db, slotId, personId, now);
		const message = seen && write(seen, personId);
		if (!message) continue;
		const targets = targetsFor(db, personId, kind, message);
		if (admit && (targets.length === 0 || !admit(personId))) continue;
		told.slot = seen;
		told.targets.push(...targets);
	}
	return told;
}

/**
 * Sends every message and waits for all of them. One browser's failure never stops the others;
 * `deliver` logs and records each. A message waits at the push service for `ttlSeconds`, and
 * replaces an earlier one with the same `topic` that is still waiting there.
 */
export async function sendTo(
	db: Db,
	sender: Sender,
	kind: Kind,
	targets: Target[],
	options: { ttlSeconds: number; topic: string },
	now: number
): Promise<void> {
	const outcomes = await Promise.allSettled(
		targets.map(({ row, payload }) =>
			deliver(db, sender, row, payload, { label: kind, ...options }, now)
		)
	);
	for (const outcome of outcomes) {
		// A send that failed is a `Delivery`, already logged. This is something else breaking.
		if (outcome.status === 'rejected') console.error(`[push] ${kind}:`, outcome.reason);
	}
}

/**
 * `sendTo` for news of a slot: the message waits at the push service until the slot ends, and
 * replaces an earlier one with the same `topic`: the slot's, unless the caller gives another.
 */
async function sendAll(
	db: Db,
	sender: Sender,
	kind: Kind,
	slot: SlotCore,
	targets: Target[],
	now: number,
	topic: string = topicFor(slot.id)
): Promise<void> {
	const ttlSeconds = Math.max(MIN_TTL_SECONDS, Math.ceil((slot.endsAt - now) / 1000));
	await sendTo(db, sender, kind, targets, { ttlSeconds, topic }, now);
}

/**
 * A slot was posted: tells each friend of its owner who can see it as open, has "A friend is
 * free" on, and has room in their count of this poster's posts (`POSTED_PUSH_LIMIT`).
 */
export async function announcePosted(
	db: Db,
	sender: Sender,
	slotId: string,
	now: number
): Promise<void> {
	const parties = partiesOf(db, slotId);
	if (!parties) return;

	const { ownerId } = parties;
	const friendIds = listFriends(db, ownerId).map((friend) => friend.id);
	const told = gather(
		db,
		slotId,
		friendIds,
		'posted',
		now,
		(seen) => (seen.view === 'open' ? (tz) => postedMessage(seen, tz, now) : null),
		(friendId) =>
			allow(`push-posted:${ownerId}:${friendId}`, POSTED_PUSH_LIMIT, POSTED_PUSH_WINDOW_MS, now)
	);
	if (!told.slot || told.targets.length === 0) return;
	await sendAll(db, sender, 'posted', told.slot, told.targets, now);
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
	// Never the owner, who did it. (A belt: no view shows an owner their own cancelled slot.)
	const wereOnIt = [...new Set([previousClaimerId, ...joinerIds])].filter(
		(personId): personId is string => personId !== null && personId !== parties.ownerId
	);
	const told = gather(db, slotId, wereOnIt, 'cancelled', now, (seen) =>
		seen.view === 'cancelled-on-me' ? (tz) => cancelledMessage(seen, tz, now) : null
	);
	if (told.slot) await sendAll(db, sender, 'cancelled', told.slot, told.targets, now);
}

/**
 * `byUserId`, the owner or the claimer, opened the call to the friends the two have in common.
 *
 * - The other of the two is told who did (their view names the opener: the claimer to the owner,
 *   the owner to the claimer), if the call is still open to them.
 * - Each friend of the owner whose view is `joinable` (a friend of the claimer too, not on the
 *   call, and a seat is free) is told they may join, on devices with "A friend is free" on. Their
 *   message names the owner and the claimer only. A friend of just one of the two gets nothing,
 *   and neither does the opener: one of the two, whose view is never `joinable`.
 *
 * How often: see `SLOT_PUSH_WINDOW_MS`.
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
	const other = gather(db, slotId, [otherId], 'opened', now, (seen) => {
		if ((seen.view !== 'mine-claimed' && seen.view !== 'claimed-by-me') || !seen.opened) {
			return null;
		}
		const openerName = seen.view === 'mine-claimed' ? seen.claimerName : seen.ownerName;
		return (tz) => openedMessage(seen, openerName, tz, now);
	});
	const pair = `push-opened-pair:${slotId}:${claimedBy}`;
	if (
		other.slot &&
		other.targets.length > 0 &&
		allow(pair, OPENED_PAIR_PUSH_LIMIT, SLOT_PUSH_WINDOW_MS, now)
	) {
		sends.push(sendAll(db, sender, 'opened', other.slot, other.targets, now));
	}

	const once = `push-opened:${slotId}:${claimedBy}`;
	// The call's own count is looked at first: a call announced already spends nobody's count.
	// It is spent only when somebody is rung, so a call that every friend's count keeps quiet now
	// may still be announced, once, if it is opened again later.
	if (!spent(once, 1, now)) {
		const friendIds = listFriends(db, ownerId).map((friend) => friend.id);
		const friends = gather(
			db,
			slotId,
			friendIds,
			'joinable',
			now,
			(seen) => (seen.view === 'joinable' ? (tz) => joinableMessage(seen, tz, now) : null),
			(friendId) =>
				allow(
					`push-opened-by:${ownerId}:${friendId}`,
					OPENED_BY_OWNER_PUSH_LIMIT,
					OPENED_BY_OWNER_PUSH_WINDOW_MS,
					now
				)
		);
		if (friends.slot && friends.targets.length > 0) {
			allow(once, 1, SLOT_PUSH_WINDOW_MS, now);
			sends.push(sendAll(db, sender, 'joinable', friends.slot, friends.targets, now));
		}
	}
	await Promise.all(sends);
}

/** The count of one person's comings and goings on one call: see `SEAT_PUSH_LIMIT`. */
function seatKey(slotId: string, personId: string): string {
	return `push-seat:${slotId}:${personId}`;
}

/**
 * `joinerId` joined the call: tells everyone else on it who (every name on a call is on the page
 * of everyone on it), and who starts the call, which changes with the first joiner. Nothing is
 * sent if that person is no longer a joiner by now. Nobody off the call is asked.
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
	// Empty when the slot is not a call any more (cancelled, or open again).
	const others = peopleOnCall(db, slotId)
		.map((person) => person.userId)
		.filter((personId) => personId !== joinerId);
	const told = gather(db, slotId, others, 'joined', now, (seen) =>
		isOnCall(seen) ? (tz) => joinedMessage(seen, joiner.name, tz, now) : null
	);
	if (!told.slot || told.targets.length === 0) return;
	if (!allow(seatKey(slotId, joinerId), SEAT_PUSH_LIMIT, SLOT_PUSH_WINDOW_MS, now)) return;
	await sendAll(db, sender, 'joined', told.slot, told.targets, now);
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

	const wereThere = people.filter((person) => person.since < at).map((person) => person.userId);
	const told = gather(db, slotId, wereThere, 'left', now, (seen, personId) => {
		if (!isOnCall(seen)) return null;
		const callsNow =
			personId === promotedId && seen.view === 'claimed-by-me' && seen.others.length === 0;
		return (tz) =>
			callsNow
				? promotedMessage(seen, leaver.name, tz, now)
				: cantMakeItMessage(seen, leaver.name, tz, now);
	});
	if (!told.slot || told.targets.length === 0) return;
	// A joiner's leaving is counted with their joining. A claimer's giving back is not.
	if (
		promotedId === null &&
		!allow(seatKey(slotId, leftId), SEAT_PUSH_LIMIT, SLOT_PUSH_WINDOW_MS, now)
	) {
		return;
	}
	await sendAll(db, sender, 'left', told.slot, told.targets, now);
}

/**
 * `authorId` wrote message `messageId` in the chat of the call on slot `slotId`: tells the other
 * people on the call who can read it, on devices with "Activity" on.
 *
 * Each of them is asked about twice, at the moment of sending: the slot rules must show them the
 * call (`gather`), and the chat rules must give them this very message (`listMessages`), from
 * which the author's name and the text are taken. So someone who came on the call after it was
 * written, who has left, or whom the owner unfriended is told nothing, and neither is anyone once
 * the slot is cancelled, open again or over. Never the author.
 *
 * How often: see `CHAT_PUSH_WINDOW_MS`. One person being over their count stops nobody else's.
 */
export async function announceChatMessage(
	db: Db,
	sender: Sender,
	slotId: string,
	authorId: string,
	messageId: string,
	now: number
): Promise<void> {
	// Empty when the slot is not a call any more (cancelled, or open again).
	const others = peopleOnCall(db, slotId)
		.map((person) => person.userId)
		.filter((personId) => personId !== authorId);
	// Everything is decided before anything is sent: a send takes time, and the call can change.
	let slot: SlotCore | null = null;
	const targets: Target[] = [];
	for (const personId of others) {
		const told = gather(db, slotId, [personId], 'chat', now, (seen) => {
			// A deliberate second lock: `listMessages` answers `null` for the same people, but the
			// chat rules are then not even asked about someone the slot rules keep off the call.
			if (!isOnCall(seen)) return null;
			const message = listMessages(db, slotId, personId, now)?.items.find(
				(item) => item.kind === 'message' && item.id === messageId
			);
			// `mine`: the author is never told, whoever the caller said wrote it.
			if (message?.kind !== 'message' || message.mine) return null;
			return (tz) => chatMessage(seen, message.authorName, message.body, tz, now);
		});
		if (!told.slot || told.targets.length === 0) continue;
		if (!allow(`push-chat:${slotId}:${personId}`, 1, CHAT_PUSH_WINDOW_MS, now)) continue;
		slot = told.slot;
		targets.push(...told.targets);
	}
	if (slot) await sendAll(db, sender, 'chat', slot, targets, now, chatTopicFor(slotId));
}
