import { fail, redirect } from '@sveltejs/kit';
import {
	createSession,
	peekDeviceLinkUser,
	redeemDeviceLink,
	revokeSession,
	setSessionCookie,
	SHORT_CODE_LENGTH
} from '#lib/server/auth/index.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { Actions, PageServerLoad } from './$types';

// This folder is public to the route guard: the load and the action check `locals.user`.

/**
 * A typed sign-in code is only about 40 bits and is redeemed on its own screen, behind a rate
 * limit. Here it counts as a dead link without the database being asked, so this address cannot
 * be used to try codes.
 */
function isShortCode(token: string): boolean {
	return token.trim().length === SHORT_CODE_LENGTH;
}

/** Looks, and redeems nothing: chat apps fetch a link to preview it. */
export const load: PageServerLoad = ({ params, locals }) => {
	const person = isShortCode(params.token)
		? null
		: peekDeviceLinkUser(getDb(), params.token, Date.now());
	// This browser is signed in already, and the link is used or expired (an installed app
	// reopening its start address, a link tapped twice) or is for the very person signed in (an
	// installed app that shares the browser's cookies, on its first launch): nothing to ask and
	// nothing to explain. The link is not used up by this.
	if (locals.user && (!person || person.id === locals.user.id)) redirect(303, '/');
	return {
		name: person?.displayName ?? null,
		// Set only when signing in would sign somebody ELSE out of this browser.
		replacesName:
			person && locals.user && locals.user.id !== person.id ? locals.user.displayName : null
	};
};

export const actions: Actions = {
	signIn: ({ params, locals, cookies }) => {
		const db = getDb();
		const now = Date.now();
		const user = isShortCode(params.token) ? null : redeemDeviceLink(db, params.token, now);
		if (!user) {
			if (locals.user) redirect(303, '/');
			// The load runs again and shows how to get a new link.
			return fail(410);
		}
		// Already signed in as this person: keep the session (and the notifications tied to it).
		// Otherwise the link's person replaces whoever was signed in on this browser.
		if (locals.user?.id !== user.id) {
			if (locals.sessionId) revokeSession(db, locals.sessionId, now);
			setSessionCookie(cookies, createSession(db, user.id, now));
		}
		redirect(303, '/');
	}
};
