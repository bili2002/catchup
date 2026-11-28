// The wording of the People page that depends on a time. Pure, so it can be tested.

import { formatTime } from '#lib/time.ts';

/** "12 Nov 2026": the day somebody joined, in the reader's zone. */
export function joinedOn(ms: number, tz: string): string {
	return new Intl.DateTimeFormat('en-GB', {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		timeZone: tz
	}).format(ms);
}

/**
 * The sentence that is copied together with a reset link, for the chat it is pasted into. The
 * day and time the link stops working are in the zone of whoever made the link: a weekday, never
 * "tomorrow", because the message may be read a day later.
 */
export function resetLinkText(expiresAt: number, tz: string): string {
	const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: tz }).format(
		expiresAt
	);
	return `Choose a new Catchup password here. Works once, until ${weekday}, ${formatTime(expiresAt, tz)}.`;
}
