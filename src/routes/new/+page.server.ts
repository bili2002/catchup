import { fail, redirect } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { listFriends } from '#lib/server/friends/index.ts';
import { notifySlotPosted } from '#lib/server/notify.ts';
import { customWindow, offeredDay, offeredStart, postedStart, presetWindow } from '#lib/presets.ts';
import {
	audienceAsked,
	audienceChoice,
	FIELD_FOR,
	postSlot,
	refusalText,
	type AudienceAsked,
	type CustomField
} from './post.ts';
import type { Actions, PageServerLoad } from './$types';

// The rules of posting (what a repeat is, when friends are told) are in ./post.ts.
//
// The presets and the custom row are buttons of one form (see the page), so both actions get the
// audience fields, and every refusal of either sends them back (`audience`) with the reason when
// it is about them.

function text(value: FormDataEntryValue | null): string {
	return typeof value === 'string' ? value : '';
}

/**
 * `now` is the server's clock, from which the page works out its presets and lists (with
 * `#lib/presets.ts`, in `data.tz`). `day` is the day the address asks the screen to be about
 * (`/new?day=2026-11-28`, as the week screen links here), or `null` when it asks for none or for
 * one that is not on offer. With a day, the screen is the custom row alone, without the presets.
 * `start` is the start time the address asks for beside that day (`&start=18:15`, a tapped time
 * on the week screen), or `null` when there is none or the form does not offer it on that day.
 * `friends` are the people a slot can be shown only to, or kept from: each one's id, name and
 * username, in the order of the friends list.
 */
export const load: PageServerLoad = ({ locals, url }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');
	const now = Date.now();
	const day = offeredDay(url.searchParams.get('day'), now, locals.tz);
	return {
		now,
		day,
		start: offeredStart(url.searchParams.get('start'), day, now, locals.tz),
		friends: listFriends(getDb(), me.id).map(({ id, displayName, username }) => ({
			id,
			name: displayName,
			username
		}))
	};
};

/** What a refusal sends back of the audience fields: as posted, and the reason if it is theirs. */
function audienceAnswer(asked: AudienceAsked, error: string | null = null) {
	return { ...asked, error };
}

export const actions: Actions = {
	/**
	 * One tap on a preset. Fields: `preset`, the tapped button's value (see `presetWindow`), and
	 * the audience fields (`audience`, `picked`: see `audienceAsked`). The note is not read: a
	 * preset posts none.
	 */
	preset: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const form = await request.formData();
		const now = Date.now();
		const asked = audienceAsked(form);

		const window = presetWindow(text(form.get('preset')), now, locals.tz);
		if (!window) {
			return fail(400, {
				preset: { id: null, message: 'Pick one of the times on offer', clashId: null },
				audience: audienceAnswer(asked)
			});
		}
		const outcome = postSlot(
			getDb(),
			me.id,
			{ ...window, audience: audienceChoice(asked) },
			now,
			notifySlotPosted
		);
		if (outcome.kind === 'posted') redirect(303, `/slots/${outcome.slotId}?posted=1`);
		const { error } = outcome;
		if (FIELD_FOR[error.code] === 'audience') {
			return fail(400, { preset: null, audience: audienceAnswer(asked, error.message) });
		}
		return fail(400, {
			preset: {
				id: window.id,
				message: refusalText(error, locals.tz, window),
				clashId: error.code === 'overlap' ? error.clash.id : null
			},
			audience: audienceAnswer(asked)
		});
	},

	/**
	 * The custom row. Fields: `day` (a date), `start` ("18:00"; see `postedStart`) and `length`
	 * (minutes), read in the viewer's zone, `note`, and the audience fields. A refusal comes back
	 * with what was posted and its reason, filed under the part of the form it is about.
	 *
	 * Also `asked`: the day the screen was opened for, when it was. The answer to a post is a page
	 * at this action's address, which names no day, so the form carries it and a refusal hands it
	 * back (checked as the address's is) for the screen to stay as it was: without the presets.
	 */
	custom: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		const form = await request.formData();
		const now = Date.now();
		const audience = audienceAsked(form);
		const asked = offeredDay(text(form.get('asked')), now, locals.tz);
		const values = {
			day: text(form.get('day')),
			start: text(form.get('start')),
			length: text(form.get('length')),
			note: text(form.get('note'))
		};
		// A reason about whom the slot is for is shown with that choice, not in the custom row.
		const refused = (field: CustomField, message: string, clashId: string | null = null) => {
			const errors: Partial<Record<Exclude<CustomField, 'audience'>, string>> =
				field === 'audience' ? {} : { [field]: message };
			return fail(400, {
				custom: { values, errors, clashId, asked },
				audience: audienceAnswer(audience, field === 'audience' ? message : null)
			});
		};

		const unlisted = 'Pick a day, a start time and a length from the lists';
		// The start field is the phone's own time picker: any minute can come, and it stands for
		// the quarter hour it falls in. That start must be one the form offers on that day.
		const start = postedStart(values.start, values.day, now, locals.tz);
		// The slot rules' words for a time that has passed (`already_ended`).
		if (!start.ok) return refused('when', start.passed ? 'That time has already passed' : unlisted);
		const window = customWindow({ ...values, start: start.start }, locals.tz);
		if (!window) return refused('when', unlisted);
		const outcome = postSlot(
			getDb(),
			me.id,
			{ ...window, note: values.note, audience: audienceChoice(audience) },
			now,
			notifySlotPosted
		);
		if (outcome.kind === 'posted') redirect(303, `/slots/${outcome.slotId}?posted=1`);
		const { error } = outcome;
		return refused(
			FIELD_FOR[error.code],
			refusalText(error, locals.tz),
			error.code === 'overlap' ? error.clash.id : null
		);
	}
};
