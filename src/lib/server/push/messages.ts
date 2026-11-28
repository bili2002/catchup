// The words of every notification. Each is built for one recipient from the slot as the slot
// rules let that recipient see it (a `SlotDetail` from `getSlotForViewer`), in their own time
// zone, so a notification can say nothing its reader could not read on the slot's page. No phone
// number and no reach note ever goes in one: a notification shows on a locked screen.

import type { PushPayload } from '#lib/push/payload.ts';
import type { SlotCore, SlotDetail } from '#lib/server/slots/index.ts';
import { hasVisible, lockScreenText } from '#lib/text.ts';
import { dayLabel, formatTimeRange } from '#lib/time.ts';

/**
 * The recipient's stored time zone, or `null` when none is known (somebody whose browser has
 * never reported one). Times are then given in UTC and say so.
 */
export type RecipientZone = string | null;

/**
 * "18:00–19:00" for a slot that starts today or is under way, else the day first: "tomorrow
 * 18:00–19:00", "Friday 18:00–19:00", "Fri 4 Dec 18:00–19:00". The day is the recipient's: a
 * slot at 23:30 in one zone is tomorrow's 00:30 in the next.
 *
 * With no zone to go by the times are UTC and are marked: "18:00–19:00 UTC". A clock time that
 * looks local and is not would send someone to the phone at the wrong hour.
 */
export function whenText(startsAt: number, endsAt: number, tz: RecipientZone, now: number): string {
	const zone = tz ?? 'UTC';
	const range = formatTimeRange(startsAt, endsAt, zone) + (tz === null ? ' UTC' : '');
	const day = dayLabel(Math.max(startsAt, now), zone, now);
	return day === 'today' ? range : `${day} ${range}`;
}

/**
 * A person's name as a notification says it: on one line, with nothing that could reorder or
 * break the words around it (`lockScreenText`), or "Someone" when nothing visible is left. Names
 * are stored that way since #42, but one stored before then may not be.
 */
function pushName(name: string): string {
	const shown = lockScreenText(name);
	return hasVisible(shown) ? shown : 'Someone';
}

/**
 * The most of a chat message a notification shows, in characters as people see them (an emoji
 * made of several code points is one), the "…" of a cut one included.
 */
export const CHAT_PUSH_MAX_LENGTH = 120;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** `text` whole if it has at most `max` characters, else its first `max - 1` and "…". */
function cut(text: string, max: number): string {
	const seen = Array.from(graphemes.segment(text), (part) => part.segment);
	return seen.length <= max ? text : `${seen.slice(0, max - 1).join('')}…`;
}

/** One notification per slot on a device: a later one about the same slot replaces it. */
function forSlot(slot: SlotCore, title: string, body: string): PushPayload {
	return { title, body, tag: `slot-${slot.id}`, url: `/slots/${slot.id}` };
}

/** To a friend of the owner: the slot is there to claim. The body is the owner's note, if any. */
export function postedMessage(slot: SlotCore, tz: RecipientZone, now: number): PushPayload {
	return forSlot(
		slot,
		`${pushName(slot.ownerName)} is free ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
		slot.note ?? 'Tap to claim it.'
	);
}

/** To the owner: a friend took the slot. */
export function claimedMessage(
	slot: SlotCore & { claimerName: string },
	tz: RecipientZone,
	now: number
): PushPayload {
	return forSlot(
		slot,
		`${pushName(slot.claimerName)} will call you ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
		'Tap to open it.'
	);
}

/** To the owner: the friend who had the slot gave it back. */
export function releasedMessage(
	slot: SlotCore & { releaserName: string },
	tz: RecipientZone,
	now: number
): PushPayload {
	return forSlot(
		slot,
		`${pushName(slot.releaserName)} can't make it`,
		`Your slot ${whenText(slot.startsAt, slot.endsAt, tz, now)} is open again.`
	);
}

/** To the friend who had claimed the slot: the owner cancelled it. */
export function cancelledMessage(slot: SlotCore, tz: RecipientZone, now: number): PushPayload {
	return forSlot(
		slot,
		`${pushName(slot.ownerName)} had to cancel ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
		'That call is off.'
	);
}

/** A catch-up as someone on its call sees it: its owner, its claimer, or a friend who joined. */
export type OnCall = Extract<SlotDetail, { view: 'mine-claimed' | 'claimed-by-me' | 'joined' }>;

/**
 * Who starts the call, as the reader's own page says it (`headingFor` on the slot's page; a test
 * holds the two together). Between two people the claimer calls the owner; once anyone has
 * joined, the owner calls everyone. It changes when someone joins or leaves, which is why every
 * notification about that says it again.
 */
export function whoCalls(slot: OnCall): string {
	switch (slot.view) {
		case 'mine-claimed':
			return slot.others.length > 0
				? 'You start the call'
				: `${pushName(slot.claimerName)} will call you`;
		case 'claimed-by-me':
			return slot.others.length > 0
				? `${pushName(slot.ownerName)} will call you`
				: `You're calling ${pushName(slot.ownerName)}`;
		case 'joined':
			return `${pushName(slot.ownerName)} will call you`;
	}
}

/**
 * To the other of a call's two people: `openerName` (the owner or the claimer, as the reader's
 * view names them) opened it to the friends they both have.
 */
export function openedMessage(
	slot: SlotCore,
	openerName: string,
	tz: RecipientZone,
	now: number
): PushPayload {
	return forSlot(
		slot,
		`${pushName(openerName)} opened your catch-up ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
		'Mutual friends can join.'
	);
}

/**
 * To a friend of both the owner and the claimer: they may join. It names those two and nobody
 * who has joined since.
 */
export function joinableMessage(
	slot: SlotCore & { claimerName: string },
	tz: RecipientZone,
	now: number
): PushPayload {
	return forSlot(
		slot,
		`${pushName(slot.ownerName)} and ${pushName(slot.claimerName)} are catching up ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
		'Tap to join them.'
	);
}

/** To someone on the call: `joinerName` (one of the `others` on their page) has joined it. */
export function joinedMessage(
	slot: OnCall,
	joinerName: string,
	tz: RecipientZone,
	now: number
): PushPayload {
	return forSlot(
		slot,
		`${pushName(joinerName)} is joining ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
		`${whoCalls(slot)}.`
	);
}

/**
 * To someone still on the call: `leaverName`, who was on it with them, has gone (a joiner left,
 * or the claimer gave their place to the first joiner), and the call goes on.
 */
export function cantMakeItMessage(
	slot: OnCall,
	leaverName: string,
	tz: RecipientZone,
	now: number
): PushPayload {
	return forSlot(
		slot,
		`${pushName(leaverName)} can't make it`,
		`${whoCalls(slot)} ${whenText(slot.startsAt, slot.endsAt, tz, now)}.`
	);
}

/**
 * To the joiner who has the claimer's place now and is alone on the call with the owner: the
 * call is theirs to make, which it was not a moment ago.
 */
export function promotedMessage(
	slot: SlotCore,
	leaverName: string,
	tz: RecipientZone,
	now: number
): PushPayload {
	return forSlot(
		slot,
		`You're calling ${pushName(slot.ownerName)} now`,
		`${pushName(leaverName)} can't make it ${whenText(slot.startsAt, slot.endsAt, tz, now)}.`
	);
}

/**
 * To someone on the call who can read it: `authorName` wrote `text` in the call's chat. Whose
 * call it is is said by its time alone, in the reader's zone; the message is the body, on one
 * line and cut short. Neither the slot's note nor a phone number is in it.
 *
 * The tag is the chat's own (`chat-<slot id>`), not the slot's: on a device a later message takes
 * the place of an earlier one of the same chat, and never of "Bob will call you" or "Mira is
 * joining", which say what the call is.
 */
export function chatMessage(
	slot: SlotCore,
	authorName: string,
	text: string,
	tz: RecipientZone,
	now: number
): PushPayload {
	return {
		// A name with nothing visible in it gives no " · " standing alone before the time.
		title: [lockScreenText(authorName), whenText(slot.startsAt, slot.endsAt, tz, now)]
			.filter(hasVisible)
			.join(' · '),
		body: cut(lockScreenText(text), CHAT_PUSH_MAX_LENGTH),
		tag: `chat-${slot.id}`,
		url: `/slots/${slot.id}`
	};
}

/**
 * News about connecting with one person: a later one about the same person takes its place on
 * the device. Nothing in the body: the title says it all, and the Friends page has the rest.
 */
function aboutConnecting(personId: string, title: string): PushPayload {
	return { title, body: '', tag: `request-${personId}`, url: '/friends' };
}

/** To the person whose username was typed: `requesterName` asks to be friends. */
export function requestMessage(requesterName: string, requesterId: string): PushPayload {
	return aboutConnecting(requesterId, `${pushName(requesterName)} wants to connect`);
}

/** To the person who asked: `accepterName` accepted, and the two are friends now. */
export function acceptedMessage(accepterName: string, accepterId: string): PushPayload {
	return aboutConnecting(accepterId, `${pushName(accepterName)} accepted`);
}
