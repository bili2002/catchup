import { error, fail, redirect } from '@sveltejs/kit';
import { SETUP_TOKEN } from '$app/env/private';
import { createSession, setSessionCookie } from '#lib/server/auth/index.ts';
import { clientAddress } from '#lib/server/client-address.ts';
import { getDb } from '#lib/server/db/index.ts';
import { addFriendship, areFriends } from '#lib/server/friends/index.ts';
import {
	INVITE_INVALID_MESSAGE,
	joinByInvite,
	lookUpInvite,
	type InviteLookup
} from '#lib/server/friends/invites.ts';
import { sharedSlotId, sharePreview } from '#lib/server/slots/share.ts';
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
 * - `join`: signed out, a friend's link. A name field.
 * - `setup`: signed out, the setup link while nobody has joined. A name field, no inviter.
 * - `connect`: signed in, not yet friends with the inviter. One button.
 * - `friends` / `own`: signed in and nothing to do.
 * - `invalid`: no such link.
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
	const page = {
		inviterName: found.kind === 'friend' ? found.inviter.displayName : null,
		next,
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
	if (me.id === found.inviter.id) return { ...page, state: 'own' as const };
	if (areFriends(getDb(), me.id, found.inviter.id)) return { ...page, state: 'friends' as const };
	return { ...page, state: 'connect' as const };
};

function text(form: FormData, name: string): string {
	const value = form.get(name);
	return typeof value === 'string' ? value : '';
}

export const actions: Actions = {
	/** Signed out: creates the person, signs this browser in and connects them with the inviter. */
	join: async (event) => {
		const now = Date.now();
		const db = getDb();
		const found = invite(event, now);
		const form = await event.request.formData();
		const name = text(form, 'name');
		const next = safeNext(text(form, 'next'));
		if (found.kind === 'unknown') return fail(404, { name, message: INVITE_INVALID_MESSAGE });

		// Already signed in (the form was left open in another tab): connect, never a second account.
		const me = event.locals.user;
		if (me) {
			if (found.kind === 'friend') addFriendship(db, me.id, found.inviter.id, now);
			redirect(303, next);
		}

		const joined = joinByInvite(
			db,
			found.kind === 'friend' ? found.inviter.id : null,
			{ displayName: name, tz: event.cookies.get(TZ_COOKIE) },
			now
		);
		if (!joined.ok) {
			return fail(joined.error.code === 'invite_invalid' ? 404 : 400, {
				name,
				message: joined.error.message
			});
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
			// Signed out in the meantime: back to this link, which now asks for a name.
			const query = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
			redirect(303, event.url.pathname + query);
		}
		if (found.kind !== 'friend') return fail(404, { name: '', message: INVITE_INVALID_MESSAGE });

		addFriendship(getDb(), me.id, found.inviter.id, now);
		redirect(303, next);
	}
};
