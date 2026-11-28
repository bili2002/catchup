import { redirect } from '@sveltejs/kit';
import { feedSections } from '#lib/feed-sections.ts';
import { getDb } from '#lib/server/db/index.ts';
import { listFriends } from '#lib/server/friends/index.ts';
import { listFeed } from '#lib/server/slots/index.ts';
import type { PageServerLoad } from './$types';

/**
 * The feed: the slots the slot rules let this person see, exactly as the rules built them, cut
 * into sections for their zone at this moment. The page asks again every half minute, so "this
 * moment" is the server's, and a slot that has ended is gone at the next asking.
 */
export const load: PageServerLoad = ({ locals }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');

	const db = getDb();
	const now = Date.now();
	return {
		sections: feedSections(listFeed(db, me.id, now), locals.tz, now),
		/** With no friends the feed can only ever hold my own slots: the page says how to start. */
		hasFriends: listFriends(db, me.id).length > 0,
		/** Joined before there were passwords and has not chosen one: the page offers to. */
		needsCredentials: me.username === null
	};
};
