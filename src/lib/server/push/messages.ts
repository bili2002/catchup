// The words of every notification. Each is built for one recipient from the slot as the slot
// rules let that recipient see it (a `SlotDetail` from `getSlotForViewer`), in their own time
// zone, so a notification can say nothing its reader could not read on the slot's page. No phone
// number and no reach note ever goes in one: a notification shows on a locked screen.

import type { PushPayload } from '#lib/push/payload.ts';
import type { SlotCore, SlotDetail } from '#lib/server/slots/index.ts';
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
 * Every format character that changes nothing visible (direction overrides and isolates,
 * zero-width spaces, the soft hyphen, …), but not those that are part of how something is drawn
 * and can neither start a line nor reorder anything: the zero-width non-joiner and joiner (a
 * family emoji, a rainbow flag, Persian and Indic words), the tag characters (the flags of
 * England, Scotland and Wales) and the Arabic, Syriac and Kaithi marks that are drawn.
 */
const DROPPED_FORMAT =
	/(?!\u200C|\u200D|[\u{E0020}-\u{E007F}\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}])\p{Cf}/gu;
/** Characters that draw as nothing and are not whitespace: Hangul and Braille blanks, U+FFFC. */
const BLANK = /[\u115F\u1160\u3164\uFFA0\u2800\uFFFC]/gu;

/**
 * Text a person typed (a chat message, a display name), made fit for one line of a locked screen:
 * every run of whitespace (line breaks and the characters that draw as blank included) is one
 * space, and control characters and the format characters that change nothing visible are
 * dropped (direction overrides and isolates, zero-width spaces). Without this a message could
 * draw what looks like a second line, or a second notification, under its own. The format
 * characters that are part of how something is drawn stay (`DROPPED_FORMAT`). Only the
 * notification is cleaned: the page shows the text as it was written.
 *
 * Used by the chat's notification only, so far: every other title carries names as they are
 * stored. Any of them can be passed through here.
 */
export function lockScreenText(typed: string): string {
	return (
		typed
			.replace(DROPPED_FORMAT, '')
			.replace(BLANK, ' ')
			// Line and paragraph separators are whitespace too: the words on each side stay apart.
			.replace(/\s+/gu, ' ')
			.replace(/\p{Cc}/gu, '')
			.replace(/ {2,}/g, ' ')
			.trim()
	);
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
		`${slot.ownerName} is free ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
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
		`${slot.claimerName} will call you ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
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
		`${slot.releaserName} can't make it`,
		`Your slot ${whenText(slot.startsAt, slot.endsAt, tz, now)} is open again.`
	);
}

/** To the friend who had claimed the slot: the owner cancelled it. */
export function cancelledMessage(slot: SlotCore, tz: RecipientZone, now: number): PushPayload {
	return forSlot(
		slot,
		`${slot.ownerName} had to cancel ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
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
			return slot.others.length > 0 ? 'You start the call' : `${slot.claimerName} will call you`;
		case 'claimed-by-me':
			return slot.others.length > 0
				? `${slot.ownerName} will call you`
				: `You're calling ${slot.ownerName}`;
		case 'joined':
			return `${slot.ownerName} will call you`;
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
		`${openerName} opened your catch-up ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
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
		`${slot.ownerName} and ${slot.claimerName} are catching up ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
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
		`${joinerName} is joining ${whenText(slot.startsAt, slot.endsAt, tz, now)}`,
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
		`${leaverName} can't make it`,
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
		`You're calling ${slot.ownerName} now`,
		`${leaverName} can't make it ${whenText(slot.startsAt, slot.endsAt, tz, now)}.`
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
			.filter(Boolean)
			.join(' · '),
		body: cut(lockScreenText(text), CHAT_PUSH_MAX_LENGTH),
		tag: `chat-${slot.id}`,
		url: `/slots/${slot.id}`
	};
}
