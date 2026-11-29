// The post screen's decisions, kept out of the route file so they can be tested: what counts as
// posting the same slot twice, when friends are told, and which part of the screen each refusal
// belongs to. Anyone signed in may post: a phone number is never asked for. Server only (it reads
// and writes slots).

import type { Db } from '#lib/server/db/open.ts';
import type { SlotAudience } from '#lib/server/db/schema.ts';
import { sameAudience, type AudienceChoice } from '#lib/server/slots/audience.ts';
import {
	createSlot,
	getSlotForViewer,
	type CreateSlotError,
	type CreateSlotErrorCode
} from '#lib/server/slots/index.ts';
import type { SlotWindow } from '#lib/presets.ts';
import { formatTime, formatTimeRange } from '#lib/time.ts';

/**
 * The parts of the form a refusal can be about. `when` is the day and the start time; `audience`
 * is who sees the slot, which goes with a preset as well as with the custom row.
 */
export type CustomField = 'when' | 'length' | 'note' | 'audience';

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
	note_too_long: 'note',
	audience_empty: 'audience',
	audience_everyone: 'audience'
};

/** Who a post asked to show the slot to, as the form sent it, to send back with a refusal. */
export type AudienceAsked = { mode: SlotAudience; picked: string[] };

/** The most friends' ids read from one post: far more than anyone has, and a bound on the echo. */
const PICKED_MAX = 500;

/**
 * The audience fields of a post: `audience` (`all`, `only` or `except`; anything else, or none,
 * is `all`, as on a page drawn without the control) and `picked`, the ticked friends' ids. Which
 * of those are friends is the slot rules' to check.
 */
export function audienceAsked(form: FormData): AudienceAsked {
	const mode = form.get('audience');
	const picked = form
		.getAll('picked')
		.filter((id): id is string => typeof id === 'string' && id.length <= 64)
		.slice(0, PICKED_MAX);
	return { mode: mode === 'only' || mode === 'except' ? mode : 'all', picked };
}

/** The asked audience as the slot rules take it. */
export function audienceChoice(asked: AudienceAsked): AudienceChoice {
	return { mode: asked.mode, userIds: asked.picked };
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

/**
 * `posted`: the poster has the slot, made just now or there already from the same post a moment
 * ago. `refused`: the slot rules said no, and nothing was posted.
 */
export type PostOutcome =
	{ kind: 'posted'; slotId: string } | { kind: 'refused'; error: CreateSlotError };

/**
 * Posts "I'm free" for the person with id `ownerId` and tells their friends through `notify`,
 * exactly once per slot made. `notify` is `notifySlotPosted`; it is passed in so a test can count the calls.
 *
 * Asking again for exactly the slot that is already there (same start, same end, same note, same
 * audience: a second tap before the first answer arrived) is not a refusal. The outcome is that slot, and
 * nobody is told twice. The same time with another note is an ordinary overlap: the note on the
 * first slot is not replaced, and the poster is told the slot exists.
 */
export function postSlot(
	db: Db,
	ownerId: string,
	input: SlotWindow & { note?: string | null; audience?: AudienceChoice },
	now: number,
	notify: (slotId: string) => void
): PostOutcome {
	const created = createSlot(db, ownerId, input, now);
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
		const existing = getSlotForViewer(db, error.clash.id, ownerId, now);
		if (
			existing &&
			existing.note === note &&
			sameAudience(db, existing.id, ownerId, input.audience ?? { mode: 'all', userIds: [] })
		) {
			return { kind: 'posted', slotId: existing.id };
		}
	}
	return { kind: 'refused', error };
}
