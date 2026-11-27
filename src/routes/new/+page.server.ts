import { fail, redirect } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { notifySlotPosted } from '#lib/server/notify.ts';
import { SLOT_NOTE_MAX_LENGTH } from '#lib/server/slots/index.ts';
import { updateProfile } from '#lib/server/users/index.ts';
import { customWindow, offeredDay, presetWindow } from '#lib/presets.ts';
import {
	CONTACT_FIELD_FOR,
	FIELD_FOR,
	hasContact,
	postSlot,
	refusalText,
	type ContactField,
	type CustomField
} from './post.ts';
import type { Actions, PageServerLoad } from './$types';

// The rules of posting (who may, what a repeat is, when friends are told) are in ./post.ts.

function text(value: FormDataEntryValue | null): string {
	return typeof value === 'string' ? value : '';
}

/**
 * `now` is the server's clock, from which the page works out its presets and lists (with
 * `#lib/presets.ts`, in `data.tz`). `needsContact` is true while the poster has neither a phone
 * number nor a reach note: the page then asks for one before anything else. `day` is the day
 * the address asks the custom row to start on (`/new?day=2026-11-28`, as the week screen links
 * here), or `null` when it asks for none or for one that is not on offer.
 */
export const load: PageServerLoad = ({ locals, url }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');
	const now = Date.now();
	return {
		now,
		day: offeredDay(url.searchParams.get('day'), now, locals.tz),
		needsContact: !hasContact(me),
		noteMaxLength: SLOT_NOTE_MAX_LENGTH
	};
};

export const actions: Actions = {
	/**
	 * The first-post step: saves a phone number, a reach note or both. At least one is needed.
	 * Both are checked before either is written. An empty field is left as it is, never cleared.
	 *
	 * Its hidden `day` field is the day the address asked for when the step was shown. The answer
	 * to this post is a page at another address, so the day is handed back with it (checked
	 * again), refused or saved, for the custom row to start on.
	 */
	contact: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const form = await request.formData();
		const values = { phone: text(form.get('phone')), reachNote: text(form.get('reachNote')) };
		const day = offeredDay(text(form.get('day')), Date.now(), locals.tz);
		const refused = (field: ContactField, message: string) => {
			const errors: Partial<Record<ContactField, string>> = { [field]: message };
			return fail(400, { contact: { values, errors }, day });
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
		if (!saved.ok) return refused(CONTACT_FIELD_FOR[saved.error.code], saved.error.message);
		// The load that follows a plain form post reads `locals.user`: give it the row as it is now,
		// so the answer to this post is already the posting screen.
		locals.user = saved.value;
		return { contactSaved: true, day };
	},

	/** One tap on a preset. Field: `preset`, the tapped button's value (see `presetWindow`). */
	preset: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const now = Date.now();

		const window = presetWindow(text((await request.formData()).get('preset')), now, locals.tz);
		if (!window) {
			return fail(400, {
				preset: { id: null, message: 'Pick one of the times on offer', clashId: null }
			});
		}
		const outcome = postSlot(getDb(), me, window, now, notifySlotPosted);
		if (outcome.kind === 'posted') redirect(303, `/slots/${outcome.slotId}?posted=1`);
		if (outcome.kind === 'needs-contact') return fail(400, { needsContact: true });
		const { error } = outcome;
		return fail(400, {
			preset: {
				id: window.id,
				message: refusalText(error, locals.tz, window),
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
		const outcome = postSlot(
			getDb(),
			me,
			{ ...window, note: values.note },
			Date.now(),
			notifySlotPosted
		);
		if (outcome.kind === 'posted') redirect(303, `/slots/${outcome.slotId}?posted=1`);
		if (outcome.kind === 'needs-contact') return fail(400, { needsContact: true });
		const { error } = outcome;
		return refused(
			FIELD_FOR[error.code],
			refusalText(error, locals.tz),
			error.code === 'overlap' ? error.clash.id : null
		);
	}
};
