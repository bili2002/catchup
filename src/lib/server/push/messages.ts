// The words of every notification. Each is built for one recipient from the slot as the slot
// rules let that recipient see it (a `SlotDetail` from `getSlotForViewer`), in their own time
// zone, so a notification can say nothing its reader could not read on the slot's page. No phone
// number and no reach note ever goes in one: a notification shows on a locked screen.

import { TEST_TAG, type PushPayload } from '#lib/push/payload.ts';
import type { SlotCore } from '#lib/server/slots/index.ts';
import { dayLabel, formatTime, formatTimeRange } from '#lib/time.ts';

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
		`Tap to see how to reach ${slot.claimerName}.`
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

/** "Send a test notification". The time tells one test from the last, which it replaces. */
export function testMessage(tz: string, now: number): PushPayload {
	return {
		title: 'Catchup test',
		body: `Notifications work on this device. Sent at ${formatTime(now, tz)}.`,
		tag: TEST_TAG,
		url: '/settings/notifications'
	};
}
