// The slot page's wording and small decisions, kept out of the components so they can be tested.
// Safe to import on the server and in the browser.

import type { Joiner, SlotDetail, SlotView } from '#lib/server/slots/index.ts';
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

/**
 * What the mutual friend who lost the race for the last seat is told. The same sentence as
 * `joinSlot`'s `full` message, repeated here for the reason `LOST_RACE_MESSAGE` is; a test holds
 * the two together.
 */
export const FULL_MESSAGE = 'This one filled up a moment ago';

/**
 * What the owner or the claimer is told when they went to close a catch-up and a friend had
 * joined in the meantime. `closeToMutuals`'s `has_joiners` message; a test holds the two together.
 */
export const HAS_JOINERS_MESSAGE = 'Someone has already joined';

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
 * owner (while it is open, open again, or claimed), the friend who claimed it and the friends
 * who joined. They are the ones who will be told when something changes; everybody else on the
 * page has nothing coming (a friend who may join is told once that they may, and no more).
 * Never where the server has no push keys: the line would lead to "not set up".
 */
export function wantsNudge(view: SlotView | null, pushConfigured: boolean): boolean {
	if (!pushConfigured) return false;
	return (
		view === 'mine-open' ||
		view === 'mine-released' ||
		view === 'mine-claimed' ||
		view === 'claimed-by-me' ||
		view === 'joined'
	);
}

/** The number for a `https://wa.me/<number>` link: a stored "+15550100" without its plus. */
export function whatsAppNumber(phone: string): string {
	return phone.replace(/\D/g, '');
}

/**
 * How much of a refused chat message is sent back to the field it was typed in, in characters
 * (code points). Four times the longest message there can be: enough to mend anything a person
 * typed, and it keeps a pasted book from coming back in the page.
 */
export const KEPT_TEXT_MAX = 2000;

/** What goes back into the chat field after a refused send: `typed`, or its first 2000 characters. */
export function keptText(typed: string): string {
	// A character is one or two UTF-16 units, so the first 2000 lie within the first 4000 units.
	const points = [...typed.slice(0, 2 * KEPT_TEXT_MAX)];
	const whole = typed.length <= 2 * KEPT_TEXT_MAX && points.length <= KEPT_TEXT_MAX;
	return whole ? typed : points.slice(0, KEPT_TEXT_MAX).join('');
}

/**
 * What the chat field holds once `sent` has been sent: nothing, or what the person went on typing
 * after it while the post was under way. `field` is what it holds now. A field that no longer
 * begins with what was sent was rewritten meanwhile, and is left as it is.
 */
export function afterSending(field: string, sent: string): string {
	return field.startsWith(sent) ? field.slice(sent.length).trimStart() : field;
}

/** What the two people of a call read on it once it is open to the friends they both have. */
export const OPENED_LINE = 'Open to mutual friends';

/**
 * What a screen reader is told when one of the two closed the call again. It is on no screen:
 * there the line above simply goes, and the way to open the call is back.
 */
export const CLOSED_LINE = 'Closed to mutual friends';

/**
 * Whether the name a form posted (`shown`, the claimer's name as the owner's open confirm had it)
 * is the name of the person who holds the slot now. Line breaks are compared as one kind and
 * whitespace around the name is left out, on both sides: a browser posts a form's line breaks as
 * CR LF, whatever they were in the page. Anything that is not text matches nothing.
 */
export function sameName(shown: unknown, current: string): boolean {
	const plain = (name: string) => name.replace(/\r\n?/g, '\n').trim();
	return typeof shown === 'string' && plain(shown) === plain(current);
}

/**
 * The people of a call besides its owner and its claimer, for a sentence that reads on after the
 * two: "With Mira", "With Mira, Teo and 2 more", "With 2 others". `others` are the joiners the
 * viewer may be told the names of, `moreCount` how many more there are. `''` when nobody has
 * joined: an opening nobody answered is never put into words.
 */
export function joiningLine(others: Joiner[], moreCount: number): string {
	const names = others.map((person) => person.name);
	if (names.length === 0) {
		if (moreCount <= 0) return '';
		return `With ${moreCount} ${moreCount === 1 ? 'other' : 'others'}`;
	}
	if (moreCount > 0) return `With ${names.join(', ')} and ${moreCount} more`;
	if (names.length === 1) return `With ${names[0]}`;
	return `With ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * What the page acknowledges after one of its own actions sent the viewer back to it:
 * - `lost`: they tried to claim and a friend was faster (`?lost=1`);
 * - `full`: they tried to join and the last seat went a moment before (`?full=1`);
 * - `released`: they gave the slot back and it is open again (`?released=1`);
 * - `left`: they are off a call that goes on without them: a joiner who left, or the claimer who
 *   gave it back while others had joined (`?left=1`);
 * - `kept`: they went to close a catch-up to their mutual friends, and one had joined in the
 *   meantime, so it stays open (`?kept=1`);
 * - `changed`: they went to open their slot to the friends they share with one person, and
 *   someone else holds it now, so it was not opened (`?changed=1`);
 * - `cancelled`: they cancelled their own slot (`?cancelled=1`);
 * - `claimed`: they went to cancel their slot as an open one, and a friend had claimed it in the
 *   meantime, so it was not cancelled (`?claimed=1`).
 */
export type Notice =
	'lost' | 'full' | 'released' | 'left' | 'kept' | 'changed' | 'cancelled' | 'claimed';

/**
 * The notice a flag in the address earns. A flag counts only while the slot is in the state that
 * action leaves behind (`view` is `null` when the viewer cannot see the slot), so a flag typed by
 * hand, or one left in the address after the slot changed again, says nothing.
 *
 * Someone who is not on a call and may not join it sees `taken` whatever the call has become, so
 * a flag typed onto that page earns the same notice in every state and tells them nothing.
 */
export function noticeFor(query: URLSearchParams, view: SlotView | null): Notice | null {
	if (query.has('lost') && view === 'taken') return 'lost';
	if (query.has('full') && view === 'taken') return 'full';
	if (query.has('released') && view === 'open') return 'released';
	// Off the call, it is theirs to join again, or (not a friend of whoever holds it now) taken.
	if (query.has('left') && (view === 'joinable' || view === 'taken')) return 'left';
	if (query.has('kept') && (view === 'mine-claimed' || view === 'claimed-by-me')) return 'kept';
	if (query.has('changed') && view === 'mine-claimed') return 'changed';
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
	// Who starts the call. Between two people the claimer calls the owner. Once anyone has joined,
	// the owner calls everyone, so nobody waits for anybody else: the claimer then reads what a
	// joiner reads. Someone who took the claimer's place reads the same two headings, and nothing
	// says that they did.
	const ownerCalls = `You're in — ${slot.ownerName} will call you ${between}`;
	switch (slot.view) {
		case 'open':
			return `${slot.ownerName} is free ${when.range} ${when.day}`;
		case 'claimed-by-me':
			return slot.others.length > 0 ? ownerCalls : `It's yours — call ${slot.ownerName} ${between}`;
		case 'mine-open':
		case 'mine-released':
			return `You're free ${when.range} ${when.day}`;
		case 'mine-claimed':
			return slot.others.length > 0
				? `You start the call ${between}`
				: `${slot.claimerName} will call you ${between}`;
		case 'joinable':
			return `${slot.ownerName} and ${slot.claimerName} are catching up ${when.range} ${when.day}`;
		case 'joined':
			return ownerCalls;
		case 'taken':
			// Who has it is not said, and is not known here.
			if (notice === 'lost') return LOST_RACE_MESSAGE;
			return notice === 'full' ? FULL_MESSAGE : 'Taken';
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
	if (notice === 'left') return "You're out.";
	// Each of the next two is said only while the page bears it out: someone is on the list, or
	// the catch-up is indeed not opened.
	if (
		notice === 'kept' &&
		(slot.view === 'mine-claimed' || slot.view === 'claimed-by-me') &&
		slot.others.length > 0
	) {
		return HAS_JOINERS_MESSAGE;
	}
	if (notice === 'changed' && slot.view === 'mine-claimed' && !slot.opened) {
		return `${slot.claimerName} has it now, so it wasn't opened.`;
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
