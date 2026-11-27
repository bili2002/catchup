// The post screen's decisions, kept out of the route file so they can be tested: who may post,
// what counts as posting the same slot twice, when friends are told, and which part of the screen
// each refusal belongs to. Server only (it reads and writes slots).

import type { Db } from '#lib/server/db/open.ts';
import type { User } from '#lib/server/db/schema.ts';
import {
	createSlot,
	getSlotForViewer,
	type CreateSlotError,
	type CreateSlotErrorCode
} from '#lib/server/slots/index.ts';
import type { ProfileErrorCode } from '#lib/server/users/index.ts';
import type { SlotWindow } from '#lib/presets.ts';
import { formatTime, formatTimeRange } from '#lib/time.ts';

/** The parts of the custom row a refusal can be about. `when` is the day and the start time. */
export type CustomField = 'when' | 'length' | 'note';
/** The parts of the contact step a refusal can be about. `form` is "neither field", or no account. */
export type ContactField = 'phone' | 'reachNote' | 'form';

/** Which part of the custom row each `createSlot` refusal is shown beside. */
export const FIELD_FOR: Record<CreateSlotErrorCode, CustomField> = {
	invalid_time: 'when',
	already_ended: 'when',
	too_little_left: 'when',
	too_far_ahead: 'when',
	overlap: 'when',
	end_before_start: 'length',
	too_short: 'length',
	too_long: 'length',
	note_too_long: 'note'
};

/** Which part of the contact step each `updateProfile` refusal is shown beside. */
export const CONTACT_FIELD_FOR: Record<ProfileErrorCode, ContactField> = {
	no_country_code: 'phone',
	invalid: 'phone',
	reach_note_too_long: 'reachNote',
	// The step never sends a name, and its user exists: these two are here for completeness.
	name_empty: 'form',
	name_too_long: 'form',
	user_not_found: 'form'
};

/** A friend who claims a slot needs one way to reach its owner. */
export function hasContact(user: Pick<User, 'phone' | 'reachNote'>): boolean {
	return Boolean(user.phone || user.reachNote);
}

/**
 * A `createSlot` refusal in words, with clock times in the viewer's zone. `overlap` names the
 * slot in the way ("You already have a slot from 18:00 to 19:00"), which its own message cannot.
 * Any other refusal of a preset is followed by the range that was tapped (`tapped`), because the
 * page that comes back may no longer show that time on the button.
 */
export function refusalText(error: CreateSlotError, tz: string, tapped?: SlotWindow): string {
	if (error.code === 'overlap') {
		const { startsAt, endsAt } = error.clash;
		return `You already have a slot from ${formatTime(startsAt, tz)} to ${formatTime(endsAt, tz)}`;
	}
	if (!tapped) return error.message;
	return `${error.message} (${formatTimeRange(tapped.startsAt, tapped.endsAt, tz)})`;
}

export type PostOutcome =
	/** The poster has the slot: made just now, or there already from the same post a moment ago. */
	| { kind: 'posted'; slotId: string }
	/** The poster has neither a phone number nor a reach note. Nothing was posted. */
	| { kind: 'needs-contact' }
	| { kind: 'refused'; error: CreateSlotError };

/**
 * Posts "I'm free" for `owner` and tells their friends through `notify`, exactly once per slot
 * made. `notify` is `notifySlotPosted`; it is passed in so a test can count the calls.
 *
 * Asking again for exactly the slot that is already there (same start, same end, same note: a
 * second tap before the first answer arrived) is not a refusal. The outcome is that slot, and
 * nobody is told twice. The same time with another note is an ordinary overlap: the note on the
 * first slot is not replaced, and the poster is told the slot exists.
 */
export function postSlot(
	db: Db,
	owner: User,
	input: SlotWindow & { note?: string | null },
	now: number,
	notify: (slotId: string) => void
): PostOutcome {
	if (!hasContact(owner)) return { kind: 'needs-contact' };

	const created = createSlot(db, owner.id, input, now);
	if (created.ok) {
		notify(created.value.id);
		return { kind: 'posted', slotId: created.value.id };
	}
	const { error } = created;
	if (
		error.code === 'overlap' &&
		error.clash.startsAt === input.startsAt &&
		error.clash.endsAt === input.endsAt
	) {
		// The note as `createSlot` would have stored it: trimmed, and nothing for an empty one.
		const note = input.note?.trim() || null;
		const existing = getSlotForViewer(db, error.clash.id, owner.id, now);
		if (existing && existing.note === note) return { kind: 'posted', slotId: existing.id };
	}
	return { kind: 'refused', error };
}
