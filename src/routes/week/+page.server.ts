import { redirect } from '@sveltejs/kit';
import { dayOptions } from '#lib/presets.ts';
import { getDb } from '#lib/server/db/index.ts';
import { listFriends } from '#lib/server/friends/index.ts';
import { listFeed } from '#lib/server/slots/index.ts';
import { tapHours, weekLayout, weekSlot } from '#lib/week-layout.ts';
import type { PageServerLoad } from './$types';

/**
 * The week: the feed's slots (the same query, so the same visibility) drawn as blocks in the
 * seven days from today, in the viewer's zone at this moment. Everything is placed here; the
 * page keeps no clock and asks again every half minute, as the feed does.
 *
 * Of each slot the page gets its id, the owner's name or "You", its times, a style and a
 * position (`weekSlot` picks them). Never the row: a note, or who joined a call, is not for this
 * screen, and who claimed a slot is named only on a call the viewer may join.
 *
 * Each day also gets what the post screen offers on it at this moment: `canPost`, whether its "+"
 * is there, and `hours`, the hours of its column that can be tapped to post a slot starting in
 * them (see `tapHours`).
 */
export const load: PageServerLoad = ({ locals }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');

	const db = getDb();
	const now = Date.now();
	const week = weekLayout(listFeed(db, me.id, now).map(weekSlot), locals.tz, now);
	// A day's "+" and its hours open the post screen on that day, so they are there only for a
	// day that screen offers, and only from its first start time: today loses its hours as they
	// pass, and drops out late in the evening, once it has no start time left.
	const firstStarts = new Map(
		dayOptions(now, locals.tz).map((option) => [option.value, option.firstStart])
	);
	return {
		week: {
			...week,
			days: week.days.map((day) => {
				const firstStart = firstStarts.get(day.date) ?? null;
				return {
					...day,
					canPost: firstStart !== null,
					hours: tapHours(week.firstHour, week.lastHour, firstStart)
				};
			})
		},
		/** With no friends the week can only ever hold my own slots: the page says how to start. */
		hasFriends: listFriends(db, me.id).length > 0
	};
};
