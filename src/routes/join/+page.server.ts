import { fail, redirect } from '@sveltejs/kit';
import { ALTCHA_HMAC_KEY } from '$app/env/private';
import { checkSignUpProof, PROOF_FIELD, proofKey } from '#lib/server/accounts/sign-up-proof.ts';
import { signInAs } from '#lib/server/auth/index.ts';
import { clientAddress } from '#lib/server/client-address.ts';
import { getDb } from '#lib/server/db/index.ts';
import { fieldAtFault, joinRefusal, text } from '#lib/server/form-fields.ts';
import { SIGN_UP_LIMIT_MESSAGE, signUp } from '#lib/server/friends/invites.ts';
import { safeNext } from '#lib/safe-next.ts';
import { TZ_COOKIE } from '#lib/time.ts';
import type { Actions, PageServerLoad } from './$types';

// The sign-up page: an account without an invite. Public to the route guard: the load and the
// action check `locals.user` themselves. Who a new account is connected with is decided only by
// invite links and shared slots, afterwards.

/**
 * `next` is where to go once signed up (`?next=`, a path on this site, kept by the sign-in
 * screen's "Create an account"). Somebody signed in already is sent there at once. `open` is
 * false while sign-up has no bot-check key (`ALTCHA_HMAC_KEY`): the page then says sign-up is
 * closed instead of asking for anything.
 */
export const load: PageServerLoad = ({ locals, url }) => {
	const next = safeNext(url.searchParams.get('next'));
	if (locals.user) redirect(303, next);
	return { next, open: proofKey(ALTCHA_HMAC_KEY) !== null };
};

export const actions: Actions = {
	/**
	 * Signed out: creates a person with the name, username and password typed, never the owner and
	 * nobody's friend, and signs this browser in. Fields: `name`, `username`, `password`, `next`
	 * and `altcha` (the bot check's answer, written by the page's scripts). A refusal comes back as
	 * `joinRefusal` describes.
	 *
	 * The bot check is first, before the sign-up limits are counted and before anything is hashed:
	 * a post without a fresh answer (no scripts, a script that only posts forms, an answer used
	 * before) costs nothing and uses up nobody's tries.
	 */
	signUp: async (event) => {
		const form = await event.request.formData();
		const next = safeNext(text(form, 'next'));
		const typed = { name: text(form, 'name'), username: text(form, 'username'), next };

		// Already signed in (the form was left open in another tab): never a second account.
		if (event.locals.user) redirect(303, next);

		const key = proofKey(ALTCHA_HMAC_KEY);
		if (!key) return fail(503, joinRefusal(typed, null, 'refused', SIGN_UP_LIMIT_MESSAGE));
		const proof = await checkSignUpProof(text(form, PROOF_FIELD), key, Date.now());
		if (!proof.ok) {
			const { code, message } = proof.error;
			return fail(400, joinRefusal(typed, null, code, message));
		}

		const db = getDb();
		const made = await signUp(
			db,
			{
				displayName: typed.name,
				tz: event.cookies.get(TZ_COOKIE),
				credentials: { username: typed.username, password: text(form, 'password') }
			},
			clientAddress(event),
			Date.now()
		);
		if (!made.ok) {
			const { code, message } = made.error;
			const status = code !== 'refused' ? 400 : message === SIGN_UP_LIMIT_MESSAGE ? 429 : 503;
			return fail(status, joinRefusal(typed, fieldAtFault(code), code, message));
		}
		signInAs(db, event.cookies, event.locals, made.value, Date.now());
		redirect(303, next);
	}
};
