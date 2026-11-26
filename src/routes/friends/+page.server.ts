import { redirect } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { listFriends, removeFriendship } from '#lib/server/friends/index.ts';
import { rotateInviteToken } from '#lib/server/friends/invites.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, url }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');
	return {
		friends: listFriends(getDb(), me.id).map(({ id, displayName }) => ({ id, displayName })),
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
		return { rotated: false };
	},

	/** Replaces my invite link; the one shared before stops working. */
	rotate: ({ locals }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		rotateInviteToken(getDb(), me.id);
		return { rotated: true };
	}
};
