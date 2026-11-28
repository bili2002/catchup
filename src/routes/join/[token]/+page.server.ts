import { error, fail, redirect } from '@sveltejs/kit';
import { SETUP_TOKEN } from '$app/env/private';
import { createSession, setSessionCookie } from '#lib/server/auth/index.ts';
import { clientAddress } from '#lib/server/client-address.ts';
import { getDb } from '#lib/server/db/index.ts';
import { USERNAME_MAX_TYPED } from '#lib/server/accounts/index.ts';
import { addFriendship, areFriends } from '#lib/server/friends/index.ts';
import {
	INVITE_INVALID_MESSAGE,
	joinByInvite,
	lookUpInvite,
	type InviteLookup
} from '#lib/server/friends/invites.ts';
import { sharedSlotId, sharePreview } from '#lib/server/slots/share.ts';
import { fieldAtFault, type CredentialField } from '#lib/field-at-fault.ts';
import { safeNext } from '#lib/safe-next.ts';
import { TZ_COOKIE } from '#lib/time.ts';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

// This folder is public to the route guard: every load and action here checks `locals.user`.

/** What the link stands for. Opening too many links that lead nowhere ends in a 429. */
function invite(event: RequestEvent, now: number): Exclude<InviteLookup, { kind: 'refused' }> {
	const found = lookUpInvite(
		getDb(),
		event.params.token,
		{ setupToken: SETUP_TOKEN, clientAddress: clientAddress(event) },
		now
	);
	if (found.kind === 'refused') {
		error(
			429,
			'Too many invite links that no longer work were opened from your network. If yours is one of them, ask your friend for a new one. Otherwise wait ten minutes and open it again.'
		);
	}
	return found;
}

/**
 * `state` is what the screen shows:
 * - `join`: signed out, a friend's link. Name, username and password.
 * - `setup`: signed out, the setup link while nobody has joined. The same fields, no inviter.
 * - `connect`: signed in, not yet friends with the inviter. One button.
 * - `friends` / `own`: signed in and nothing to do here: with a `next` the visitor is sent on to
 *   it (somebody who signed in from a shared slot link ends on the slot), otherwise told so.
 * - `invalid`: no such link.
 *
 * `signInNext` is where "Already joined? Sign in" comes back to after signing in: this link,
 * with its `next`. Only for a signed-out visitor of a link that exists.
 *
 * `preview` is the card a chat app draws when this screen was reached from a shared slot link
 * (`next` is that slot's page): present only while the slot is the inviter's own, open and not
 * over, and the only thing here that comes from a slot. See `sharePreview`.
 */
export const load: PageServerLoad = (event) => {
	const now = Date.now();
	const found = invite(event, now);
	const me = event.locals.user;
	const next = safeNext(event.url.searchParams.get('next'));
	const here = event.url.pathname + (next === '/' ? '' : `?next=${encodeURIComponent(next)}`);
	const page = {
		inviterName: found.kind === 'friend' ? found.inviter.displayName : null,
		next,
		signInNext: !me && found.kind === 'friend' ? here : null,
		preview:
			found.kind === 'friend'
				? sharePreview(getDb(), sharedSlotId(next), found.inviter.id, now)
				: null
	};

	if (found.kind === 'unknown') {
		return { ...page, state: 'invalid' as const, invalidMessage: INVITE_INVALID_MESSAGE };
	}
	if (found.kind === 'setup') return { ...page, state: 'setup' as const };
	if (!me) return { ...page, state: 'join' as const };
	const own = me.id === found.inviter.id;
	if (!own && !areFriends(getDb(), me.id, found.inviter.id)) {
		return { ...page, state: 'connect' as const };
	}
	// A look only: nothing is created by going on.
	if (next !== '/') redirect(303, next);
	return { ...page, state: own ? ('own' as const) : ('friends' as const) };
};

function text(form: FormData, name: string): string {
	const value = form.get(name);
	return typeof value === 'string' ? value : '';
}

/**
 * What a refused post gets back: the name and username as typed, the field the reason is about
 * (`null` when it is about none) and the reason. Never the password.
 */
function refusal(
	typed: { name: string; username: string },
	field: CredentialField | null,
	code: string,
	message: string
) {
	return {
		name: typed.name,
		// Text too long to be looked at as a username is not sent back either.
		username: typed.username.length > USERNAME_MAX_TYPED ? '' : typed.username,
		field,
		code,
		message
	};
}

export const actions: Actions = {
	/**
	 * Signed out: creates the person with the name, username and password they typed, signs this
	 * browser in and connects them with the inviter. Fields: `name`, `username`, `password`,
	 * `next`. A refusal comes back as `refusal` describes.
	 */
	join: async (event) => {
		const now = Date.now();
		const db = getDb();
		const found = invite(event, now);
		const form = await event.request.formData();
		const typed = { name: text(form, 'name'), username: text(form, 'username') };
		const next = safeNext(text(form, 'next'));
		if (found.kind === 'unknown') {
			return fail(404, refusal(typed, null, 'invite_invalid', INVITE_INVALID_MESSAGE));
		}

		// Already signed in (the form was left open in another tab): connect, never a second account.
		const me = event.locals.user;
		if (me) {
			if (found.kind === 'friend') addFriendship(db, me.id, found.inviter.id, now);
			redirect(303, next);
		}

		const joined = await joinByInvite(
			db,
			found.kind === 'friend' ? found.inviter.id : null,
			{
				displayName: typed.name,
				tz: event.cookies.get(TZ_COOKIE),
				credentials: { username: typed.username, password: text(form, 'password') }
			},
			now
		);
		if (!joined.ok) {
			const { code, message } = joined.error;
			const status = code === 'invite_invalid' ? 404 : code === 'refused' ? 503 : 400;
			return fail(status, refusal(typed, fieldAtFault(code), code, message));
		}
		setSessionCookie(event.cookies, createSession(db, joined.value.id, now));
		redirect(303, next);
	},

	/** Signed in: becomes friends with the inviter. */
	connect: async (event) => {
		const now = Date.now();
		const found = invite(event, now);
		const form = await event.request.formData();
		const next = safeNext(text(form, 'next'));

		const me = event.locals.user;
		if (!me) {
			// Signed out in the meantime: back to this link, which now asks who they are.
			const query = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
			redirect(303, event.url.pathname + query);
		}
		if (found.kind !== 'friend') {
			return fail(
				404,
				refusal({ name: '', username: '' }, null, 'invite_invalid', INVITE_INVALID_MESSAGE)
			);
		}

		addFriendship(getDb(), me.id, found.inviter.id, now);
		redirect(303, next);
	}
};
