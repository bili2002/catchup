import { redirect } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { listFriends, removeFriendship } from '#lib/server/friends/index.ts';
import { rotateInviteToken } from '#lib/server/friends/invites.ts';
import type { Actions, PageServerLoad } from './$types';

// After a plain form post (no scripts) SvelteKit runs the action and then the loads on the SAME
// event: `locals.user` is the row the hook read before the action. An action that changes that
// row must put the change into `locals.user` too, or the page is drawn from the old values.

export const load: PageServerLoad = ({ locals, url }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');
	return {
		// The username is for telling a friend theirs when they have forgotten it.
		friends: listFriends(getDb(), me.id).map(({ id, displayName, username }) => ({
			id,
			displayName,
			username
		})),
		// The person's own link: theirs to see and to share.
		inviteUrl: `${url.origin}/join/${me.inviteToken}`
	};
};

export const actions: Actions = {
	/** Disconnects me from one friend. Removing someone who is no longer a friend changes nothing. */
	remove: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const friendId = (await request.formData()).get('friendId');
		if (typeof friendId === 'string') removeFriendship(getDb(), me.id, friendId, Date.now());
	},

	/** Replaces my invite link; the one shared before stops working. */
	rotate: ({ locals }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		me.inviteToken = rotateInviteToken(getDb(), me.id);
		return { rotated: true };
	}
};
