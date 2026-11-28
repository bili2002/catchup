import { fail, redirect } from '@sveltejs/kit';
import {
	passwordResetUsedBy,
	peekPasswordReset,
	redeemPasswordReset
} from '#lib/server/accounts/index.ts';
import { signInAs } from '#lib/server/auth/index.ts';
import { getDb } from '#lib/server/db/index.ts';
import { text, usernameAsTyped } from '#lib/server/form-fields.ts';
import { fieldAtFault } from '#lib/field-at-fault.ts';
import type { Actions, PageServerLoad } from './$types';

// This folder is public to the route guard: the load and the action check `locals.user`.
// The address is a key to somebody's account: nothing here logs, prints or returns the token.

/**
 * Looks, and changes nothing: chat apps fetch a link to preview it. `state` is what the screen
 * shows:
 * - `choose`: the link works. Whose password it sets (`displayName`, and `username`, which is
 *   null for somebody who must choose one too). `signsOut` is in the data only when saving would
 *   sign somebody ELSE out of this browser: that person's name.
 * - `used`: the link was used up by the very person who is signed in here.
 * - `invalid`: used, expired or never existed, with nothing to tell which.
 */
export const load: PageServerLoad = ({ params, locals, setHeaders }) => {
	// Kept by no cache, and never sent on as the address the visitor came from.
	setHeaders({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
	const db = getDb();
	const me = locals.user;
	const found = peekPasswordReset(db, params.token, Date.now());
	if (found) {
		return {
			state: 'choose' as const,
			displayName: found.displayName,
			username: found.username,
			...(me && me.id !== found.userId ? { signsOut: me.displayName } : {})
		};
	}
	if (me && passwordResetUsedBy(db, params.token) === me.id) return { state: 'used' as const };
	return { state: 'invalid' as const };
};

export const actions: Actions = {
	/**
	 * Uses the link up: sets its person's password (and their username, if they had none), signs
	 * them out everywhere and signs this browser in as them. Fields: `password`, and `username`,
	 * which counts only for somebody who has none.
	 *
	 * A link that no longer works answers `{ gone: true }`. A refused username or password, or a
	 * busy server, answers `{ username, field, message }` and leaves the link unused: never the
	 * password.
	 */
	set: async ({ params, locals, cookies, request }) => {
		const form = await request.formData();
		const username = text(form, 'username');
		const db = getDb();
		const now = Date.now();

		const redeemed = await redeemPasswordReset(
			db,
			params.token,
			{ username, password: text(form, 'password') },
			now
		);
		if (!redeemed.ok) {
			const { code, message } = redeemed.error;
			if (code === 'reset_invalid') return fail(410, { gone: true as const });
			return fail(code === 'refused' ? 503 : 400, {
				username: usernameAsTyped(username),
				field: fieldAtFault(code),
				message
			});
		}
		const person = redeemed.value;
		// Every session of theirs was just ended, this browser's included: to `signInAs`, a browser
		// that was signed in as them is one where nobody is, or it would change nothing and leave
		// them signed out. Somebody else's session here is ended by it, as with any sign-in.
		const current = locals.user?.id === person.id ? { user: null, sessionId: null } : locals;
		signInAs(db, cookies, current, person, now);
		redirect(303, '/');
	}
};
