import { redirect } from '@sveltejs/kit';
import { dayOptions } from '#lib/presets.ts';
import { getDb } from '#lib/server/db/index.ts';
import { listFriends } from '#lib/server/friends/index.ts';
import { listFeed } from '#lib/server/slots/index.ts';
import { weekLayout, weekSlot } from '#lib/week-layout.ts';
import type { PageServerLoad } from './$types';

/**
 * The week: the feed's slots (the same query, so the same visibility) drawn as blocks in the
 * seven days from today, in the viewer's zone at this moment. Everything is placed here; the
 * page keeps no clock and asks again every half minute, as the feed does.
 *
 * Of each slot the page gets its id, the owner's name or "You", its times, a style and a
 * position (`weekSlot` picks them). Never the row: a note, or who joined a call, is not for this
 * screen, and who claimed a slot is named only on a call the viewer may join.
 */
export const load: PageServerLoad = ({ locals }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');

	const db = getDb();
	const now = Date.now();
	const week = weekLayout(listFeed(db, me.id, now).map(weekSlot), locals.tz, now);
	// A day's "+" opens the post screen on that day, so it is there only for a day that screen
	// offers: today drops out late in the evening, once it has no start time left.
	const offered = new Set(dayOptions(now, locals.tz).map((option) => option.value));
	return {
		week: {
			...week,
			days: week.days.map((day) => ({ ...day, canPost: offered.has(day.date) }))
		},
		/** With no friends the week can only ever hold my own slots: the page says how to start. */
		hasFriends: listFriends(db, me.id).length > 0
	};
};
