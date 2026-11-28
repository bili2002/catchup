import { fail, redirect } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { text, usernameAsTyped } from '#lib/server/form-fields.ts';
import { listFriends, removeFriendship } from '#lib/server/friends/index.ts';
import { rotateInviteToken } from '#lib/server/friends/invites.ts';
import {
	acceptRequest,
	cancelRequest,
	declineRequest,
	listRequests,
	NOW_FRIENDS,
	REQUEST_SENT,
	sendRequest,
	type SendErrorCode
} from '#lib/server/friends/requests.ts';
import { notifyFriendRequest, notifyRequestAccepted } from '#lib/server/notify.ts';
import type { Actions, PageServerLoad } from './$types';

// After a plain form post (no scripts) SvelteKit runs the action and then the loads on the SAME
// event: `locals.user` is the row the hook read before the action. An action that changes that
// row must put the change into `locals.user` too, or the page is drawn from the old values.

export const load: PageServerLoad = ({ locals, url }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');
	const db = getDb();
	const { incoming, outgoing } = listRequests(db, me.id);
	return {
		// The username is for telling a friend theirs when they have forgotten it.
		friends: listFriends(db, me.id).map(({ id, displayName, username }) => ({
			id,
			displayName,
			username
		})),
		// Who asks me: their name and username. What I asked: only the username I typed.
		requests: {
			incoming: incoming.map(({ fromId, displayName, username }) => ({
				fromId,
				displayName,
				username
			})),
			outgoing: outgoing.map(({ username }) => ({ username }))
		},
		// The person's own link: theirs to see and to share.
		inviteUrl: `${url.origin}/join/${me.inviteToken}`
	};
};

/** In the address after an Accept that made two people friends. */
const CONNECTED = 'connected=1';

const REFUSAL_STATUS: Record<SendErrorCode, number> = {
	no_one: 404,
	self: 400,
	already_friends: 409,
	too_many_lookups: 429,
	too_many_pending: 429
};

export const actions: Actions = {
	/**
	 * Asks the person with the typed `username` to be friends (`sendRequest`). Answers
	 * `{ add: { outcome, message } }`, or a refusal `{ add: { code, message, typed } }`.
	 */
	add: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const typed = text(await request.formData(), 'username');
		const sent = sendRequest(getDb(), me.id, typed, Date.now());
		if (!sent.ok) {
			const { code, message } = sent.error;
			return fail(REFUSAL_STATUS[code], { add: { code, message, typed: usernameAsTyped(typed) } });
		}
		if (sent.value.kind === 'friends') {
			notifyRequestAccepted(me.id, sent.value.withId);
			return { add: { outcome: 'friends' as const, message: NOW_FRIENDS } };
		}
		if (sent.value.notify) notifyFriendRequest(me.id, sent.value.toId);
		return { add: { outcome: 'sent' as const, message: REQUEST_SENT } };
	},

	/**
	 * Accepts the request from `userId`: back to Friends with `?connected=1`, which says "You're
	 * now friends". One that is no longer waiting changes nothing and says nothing.
	 */
	accept: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const fromId = text(await request.formData(), 'userId');
		if (fromId && acceptRequest(getDb(), me.id, fromId, Date.now())) {
			notifyRequestAccepted(me.id, fromId);
			redirect(303, `/friends?${CONNECTED}`);
		}
		redirect(303, '/friends');
	},

	/** Declines the request from `userId`: off my list; its sender is not told. */
	decline: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const fromId = text(await request.formData(), 'userId');
		if (fromId) declineRequest(getDb(), me.id, fromId, Date.now());
		redirect(303, '/friends');
	},

	/** Takes back my request to the person with `username`. */
	cancel: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const username = text(await request.formData(), 'username');
		if (username) cancelRequest(getDb(), me.id, username, Date.now());
		redirect(303, '/friends');
	},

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
