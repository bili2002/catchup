import { fail, redirect } from '@sveltejs/kit';
import { verifySignIn } from '#lib/server/accounts/index.ts';
import { signInAs } from '#lib/server/auth/index.ts';
import { redeemSignInCode } from '#lib/server/auth/sign-in-code.ts';
import { clientAddress } from '#lib/server/client-address.ts';
import { getDb } from '#lib/server/db/index.ts';
import { text, usernameAsTyped } from '#lib/server/form-fields.ts';
import { safeNext } from '#lib/safe-next.ts';
import type { Actions, PageServerLoad } from './$types';

/**
 * The sign-in screen. `next` is where to go once signed in (`?next=`, a path on this site: an
 * invite link's "Already joined? Sign in" passes its own address); somebody who is signed in
 * already is sent there at once.
 */
export const load: PageServerLoad = ({ locals, url }) => {
	const next = safeNext(url.searchParams.get('next'));
	if (locals.user) redirect(303, next);
	return { next };
};

export const actions: Actions = {
	/**
	 * Signs this browser in with a username and password. Fields: `username`, `password`, `next`.
	 * A refusal comes back as `{ username, next, message }`: the username as typed, never the
	 * password, and one message whatever was wrong (see `verifySignIn`), or how long to wait once
	 * a limit on wrong tries is used up. `next` comes back too: the page that shows the refusal is
	 * at the action's address, which has no `?next=` for the load to read.
	 */
	signIn: async (event) => {
		const { request, locals, cookies } = event;
		const form = await request.formData();
		const username = text(form, 'username');
		const next = safeNext(text(form, 'next'));
		const db = getDb();
		const now = Date.now();

		const verified = await verifySignIn(
			db,
			{ username, password: text(form, 'password') },
			clientAddress(event),
			now
		);
		if (!verified.ok) {
			return fail(verified.error.code === 'refused' ? 429 : 400, {
				username: usernameAsTyped(username),
				next,
				message: verified.error.message
			});
		}
		signInAs(db, cookies, locals, verified.value, now);
		redirect(303, next);
	},

	/**
	 * Signs this browser in with a typed code (made on `/settings/install`). This is the only
	 * place a typed code is accepted, and wrong tries are counted per address: see
	 * `redeemSignInCode`. Fields: `code`, `next`. A refusal comes back as
	 * `{ typed, next, message }`.
	 */
	code: async (event) => {
		const { request, locals, cookies } = event;
		const form = await request.formData();
		const typed = text(form, 'code');
		const next = safeNext(text(form, 'next'));
		const db = getDb();
		const now = Date.now();

		const redeemed = redeemSignInCode(db, typed, clientAddress(event), now);
		if (!redeemed.ok) {
			return fail(redeemed.error.code === 'refused' ? 429 : 400, {
				typed,
				next,
				message: redeemed.error.message
			});
		}
		signInAs(db, cookies, locals, redeemed.value, now);
		redirect(303, next);
	}
};
