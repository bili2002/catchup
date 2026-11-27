import { fail, redirect } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import type { User } from '#lib/server/db/schema.ts';
import { notifySlotPosted } from '#lib/server/notify.ts';
import {
	createSlot,
	SLOT_NOTE_MAX_LENGTH,
	type CreateSlotError,
	type CreateSlotErrorCode
} from '#lib/server/slots/index.ts';
import { updateProfile } from '#lib/server/users/index.ts';
import { customWindow, presetWindow, type SlotWindow } from '#lib/presets.ts';
import { formatTime, formatTimeRange } from '#lib/time.ts';
import type { Actions, PageServerLoad } from './$types';

/** The parts of the custom row a refusal can be about. */
type CustomField = 'when' | 'length' | 'note';
type ContactField = 'phone' | 'reachNote' | 'form';

/** Which part of the custom row each `createSlot` refusal is shown beside. */
const FIELD_FOR: Record<CreateSlotErrorCode, CustomField> = {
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

/** A friend who claims a slot needs one way to reach its owner. */
function hasContact(user: User): boolean {
	return Boolean(user.phone || user.reachNote);
}

function text(value: FormDataEntryValue | null): string {
	return typeof value === 'string' ? value : '';
}

/** A refusal in words. Only `overlap` needs help: its message cannot name a clock time itself. */
function refusal(error: CreateSlotError, tz: string): string {
	if (error.code !== 'overlap') return error.message;
	const { startsAt, endsAt } = error.clash;
	return `You already have a slot from ${formatTime(startsAt, tz)} to ${formatTime(endsAt, tz)}`;
}

/**
 * Posts the slot and sends its owner to its page; comes back only when the rules refused it.
 *
 * Asking again for exactly a slot that is already there (a second tap before the first answer
 * arrived) is not a refusal: it leads to that slot, and friends are not told twice.
 */
function post(ownerId: string, window: SlotWindow, note: string | null): CreateSlotError {
	const { startsAt, endsAt } = window;
	const created = createSlot(getDb(), ownerId, { startsAt, endsAt, note }, Date.now());
	if (created.ok) {
		notifySlotPosted(created.value.id);
		redirect(303, `/slots/${created.value.id}?posted=1`);
	}
	const { error } = created;
	if (
		error.code === 'overlap' &&
		error.clash.startsAt === startsAt &&
		error.clash.endsAt === endsAt
	) {
		redirect(303, `/slots/${error.clash.id}?posted=1`);
	}
	return error;
}

/**
 * `now` is the server's clock, from which the page works out its presets and lists (with
 * `#lib/presets.ts`, in `data.tz`). `needsContact` is true while the poster has neither a phone
 * number nor a reach note: the page then asks for one before anything else.
 */
export const load: PageServerLoad = ({ locals }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');
	return {
		now: Date.now(),
		needsContact: !hasContact(me),
		noteMaxLength: SLOT_NOTE_MAX_LENGTH
	};
};

export const actions: Actions = {
	/**
	 * The first-post step: saves a phone number, a reach note or both. At least one is needed.
	 * Both are checked before either is written. An empty field is left as it is, never cleared.
	 */
	contact: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const form = await request.formData();
		const values = { phone: text(form.get('phone')), reachNote: text(form.get('reachNote')) };
		const refused = (field: ContactField, message: string) => {
			const errors: Partial<Record<ContactField, string>> = { [field]: message };
			return fail(400, { contact: { values, errors } });
		};

		const phone = values.phone.trim();
		const reachNote = values.reachNote.trim();
		if (!phone && !reachNote) {
			return refused('form', 'Add a phone number or a note, so your friend knows how to reach you');
		}
		const saved = updateProfile(getDb(), me.id, {
			...(phone && { phone }),
			...(reachNote && { reachNote })
		});
		if (!saved.ok) {
			const { code, message } = saved.error;
			const field =
				code === 'reach_note_too_long' ? 'reachNote' : code === 'user_not_found' ? 'form' : 'phone';
			return refused(field, message);
		}
		// The load that follows a plain form post reads `locals.user`: give it the row as it is now,
		// so the answer to this post is already the posting screen.
		locals.user = saved.value;
		return { contactSaved: true };
	},

	/** One tap on a preset. Field: `preset`, the tapped button's value (see `presetWindow`). */
	preset: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		if (!hasContact(me)) return fail(400, { needsContact: true });

		const window = presetWindow(text((await request.formData()).get('preset')), Date.now());
		if (!window) {
			return fail(400, { preset: { id: null, message: 'Pick one of the times on offer' } });
		}
		const error = post(me.id, window, null);
		// The page that comes back may no longer show the time that was tapped, so name it.
		const range = formatTimeRange(window.startsAt, window.endsAt, locals.tz);
		return fail(400, {
			preset: {
				id: window.id,
				message:
					error.code === 'overlap' ? refusal(error, locals.tz) : `${error.message} (${range})`,
				clashId: error.code === 'overlap' ? error.clash.id : null
			}
		});
	},

	/**
	 * The custom row. Fields: `day` (a date), `start` ("18:00") and `length` (minutes), read in
	 * the viewer's zone, and `note`. A refusal comes back with what was posted and its reason,
	 * filed under the part of the row it is about.
	 */
	custom: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		if (!hasContact(me)) return fail(400, { needsContact: true });

		const form = await request.formData();
		const values = {
			day: text(form.get('day')),
			start: text(form.get('start')),
			length: text(form.get('length')),
			note: text(form.get('note'))
		};
		const refused = (field: CustomField, message: string, clashId: string | null = null) => {
			const errors: Partial<Record<CustomField, string>> = { [field]: message };
			return fail(400, { custom: { values, errors, clashId } });
		};

		const window = customWindow(values, locals.tz);
		if (!window) return refused('when', 'Pick a day, a start time and a length from the lists');
		const error = post(me.id, window, values.note);
		return refused(
			FIELD_FOR[error.code],
			refusal(error, locals.tz),
			error.code === 'overlap' ? error.clash.id : null
		);
	}
};
