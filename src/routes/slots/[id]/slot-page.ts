// The slot page's wording and small decisions, kept out of the components so they can be tested.
// Safe to import on the server and in the browser.

import type { SlotDetail, SlotView } from '#lib/server/slots/index.ts';
import {
	datePartsInZone,
	dayLabel,
	formatTime,
	formatTimeRange,
	isValidTimeZone
} from '#lib/time.ts';

/**
 * What the friend who lost a race for a slot is told. The same sentence as `claimSlot`'s
 * `already_claimed` message: the claim action answers with a redirect, which cannot carry the
 * message, so it is repeated here and a test holds the two together.
 */
export const LOST_RACE_MESSAGE = 'Someone got there a moment before you';

/** A slot's time as the page words it, in the viewer's zone. */
export type When = {
	/** "18:00" */
	from: string;
	/** "19:00" */
	to: string;
	/** "18:00–19:00" */
	range: string;
	/** "today", "tomorrow", "on Friday" or "on Fri 4 Dec": reads on after a time or a range. */
	day: string;
};

/**
 * The day of `ms` for the end of a sentence: "… 18:00–19:00 today", "… tomorrow", "… on Friday".
 * `dayLabel` with the "on" a weekday or a date needs there.
 */
export function dayPhrase(ms: number, tz: string, now: number): string {
	const label = dayLabel(ms, tz, now);
	return label === 'today' || label === 'tomorrow' ? label : `on ${label}`;
}

/**
 * The parts the page's sentences are built from. The day is the day the slot starts; a slot that
 * is already under way is "today", also when it began before midnight.
 */
export function describeWhen(startsAt: number, endsAt: number, tz: string, now: number): When {
	return {
		from: formatTime(startsAt, tz),
		to: formatTime(endsAt, tz),
		range: formatTimeRange(startsAt, endsAt, tz),
		day: dayPhrase(Math.max(startsAt, now), tz, now)
	};
}

/**
 * True when clocks in the two zones show the same date and time at `ms`: the zones are the same
 * number of hours from UTC then, whatever they are called (Sofia and Athens).
 */
export function sameClockAt(ms: number, tzA: string, tzB: string): boolean {
	const a = datePartsInZone(ms, tzA);
	const b = datePartsInZone(ms, tzB);
	return (['year', 'month', 'day', 'hour', 'minute'] as const).every((part) => a[part] === b[part]);
}

/**
 * True when the shared sentence should say whose clock its times are on: some friend's clock
 * shows another time than the owner's (`tz`) when the slot starts or when it ends. The end counts
 * too, for a slot that runs across a clock change in one of the two places.
 *
 * `friendZones` are the friends' stored zones. A friend whose zone is not known (`null`) is left
 * out, and so is one whose stored zone this runtime cannot read.
 */
export function onAnotherClock(
	startsAt: number,
	endsAt: number,
	tz: string,
	friendZones: (string | null)[]
): boolean {
	return friendZones.some(
		(zone) =>
			zone !== null &&
			isValidTimeZone(zone) &&
			!(sameClockAt(startsAt, zone, tz) && sameClockAt(endsAt, zone, tz))
	);
}

/**
 * The sentence an owner shares with the link to their open slot. `when` is in the owner's zone;
 * `myTime` says so in the sentence (see `onAnotherClock`).
 */
export function shareText(when: When, myTime: boolean): string {
	return `I'm free ${when.range}${myTime ? ' my time' : ''} ${when.day} if anyone fancies a call`;
}

/**
 * The headline for someone who opened a shared link and is not yet connected with the person who
 * shared it. It names that person and says nothing of the slot.
 */
export function sharedHeading(sharerName: string): string {
	return `${sharerName} shared this with you`;
}

/**
 * Whether this viewer's page gets the line "Want to hear about this straight away?": the slot's
 * owner (while it is open, open again, or claimed) and the friend who claimed it. They are the
 * two who will be told when something changes; everybody else on the page has nothing coming.
 * Never where the server has no push keys: the line would lead to "not set up".
 */
export function wantsNudge(view: SlotView | null, pushConfigured: boolean): boolean {
	if (!pushConfigured) return false;
	return (
		view === 'mine-open' ||
		view === 'mine-released' ||
		view === 'mine-claimed' ||
		view === 'claimed-by-me'
	);
}

/** The number for a `https://wa.me/<number>` link: a stored "+15550100" without its plus. */
export function whatsAppNumber(phone: string): string {
	return phone.replace(/\D/g, '');
}

/**
 * What the page acknowledges after one of its own actions sent the viewer back to it:
 * - `lost`: they tried to claim and a friend was faster (`?lost=1`);
 * - `released`: they gave the slot back (`?released=1`);
 * - `cancelled`: they cancelled their own slot (`?cancelled=1`);
 * - `claimed`: they went to cancel their slot as an open one, and a friend had claimed it in the
 *   meantime, so it was not cancelled (`?claimed=1`).
 */
export type Notice = 'lost' | 'released' | 'cancelled' | 'claimed';

/**
 * The notice a flag in the address earns. A flag counts only while the slot is in the state that
 * action leaves behind (`view` is `null` when the viewer cannot see the slot), so a flag typed by
 * hand, or one left in the address after the slot changed again, says nothing.
 */
export function noticeFor(query: URLSearchParams, view: SlotView | null): Notice | null {
	if (query.has('lost') && view === 'taken') return 'lost';
	if (query.has('released') && view === 'open') return 'released';
	if (query.has('cancelled') && view === null) return 'cancelled';
	if (query.has('claimed') && view === 'mine-claimed') return 'claimed';
	return null;
}

/**
 * The page's one headline, also its tab title (which is what a screen reader announces after an
 * action brought the viewer back here): what the slot is to this viewer, in a sentence. `slot`
 * and `when` are `null` together, for a slot the viewer cannot see.
 */
export function headingFor(
	slot: SlotDetail | null,
	when: When | null,
	notice: Notice | null
): string {
	if (!slot || !when) return notice === 'cancelled' ? 'Cancelled' : "That one's gone";
	const between = `between ${when.from} and ${when.to} ${when.day}`;
	switch (slot.view) {
		case 'open':
			return `${slot.ownerName} is free ${when.range} ${when.day}`;
		case 'claimed-by-me':
			return `It's yours — call ${slot.ownerName} ${between}`;
		case 'mine-open':
		case 'mine-released':
			return `You're free ${when.range} ${when.day}`;
		case 'mine-claimed':
			return `${slot.claimerName} will call you ${between}`;
		// Placeholders: the group screens issue (#25) owns these two headings and their wording.
		case 'joinable':
			return 'Open to join';
		case 'joined':
			return "You're in";
		case 'taken':
			// Who has it is not said, and is not known here.
			return notice === 'lost' ? LOST_RACE_MESSAGE : 'Taken';
		case 'cancelled-on-me':
			return `${slot.ownerName} had to cancel this one`;
	}
}

/**
 * The line above the slot that acknowledges what the viewer just did, or `''`. It goes in the
 * page's status region.
 */
export function statusFor(slot: SlotDetail | null, notice: Notice | null): string {
	if (!slot) return '';
	if (notice === 'released') return `You gave it back. ${slot.ownerName} sees it's open again.`;
	if (notice === 'claimed' && slot.view === 'mine-claimed') {
		return `${slot.claimerName} just claimed this — cancel again if you still need to`;
	}
	return '';
}

/**
 * The quiet line under the heading of a slot with nothing left for the viewer to do on it, or
 * `''`: whose it was and when, or what their own cancelling did.
 */
export function detailFor(
	slot: SlotDetail | null,
	when: When | null,
	notice: Notice | null
): string {
	if (!slot || !when) return notice === 'cancelled' ? "Your friends won't see it any more." : '';
	if (slot.view === 'taken') return `${slot.ownerName} · ${when.range} ${when.day}`;
	if (slot.view === 'cancelled-on-me') return `${when.range} ${when.day}`;
	return '';
}
