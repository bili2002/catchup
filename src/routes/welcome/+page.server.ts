import { fail, redirect } from '@sveltejs/kit';
import { createSession, revokeSession, setSessionCookie } from '#lib/server/auth/index.ts';
import { redeemSignInCode } from '#lib/server/auth/sign-in-code.ts';
import { clientAddress } from '#lib/server/client-address.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { Actions } from './$types';

export const actions: Actions = {
	/**
	 * Signs this browser in with a typed code (made on `/settings/install`). This is the only
	 * place a typed code is accepted, and wrong tries are counted per address: see
	 * `redeemSignInCode`. A refusal comes back with what was typed and the reason.
	 */
	code: async (event) => {
		const { request, locals, cookies } = event;
		const value = (await request.formData()).get('code');
		const typed = typeof value === 'string' ? value : '';
		const db = getDb();
		const now = Date.now();

		const redeemed = redeemSignInCode(db, typed, clientAddress(event), now);
		if (!redeemed.ok) {
			return fail(redeemed.error.code === 'refused' ? 429 : 400, {
				typed,
				message: redeemed.error.message
			});
		}
		// As with a sign-in link: the same person keeps their session, anybody else is replaced.
		if (locals.user?.id !== redeemed.value.id) {
			if (locals.sessionId) revokeSession(db, locals.sessionId, now);
			setSessionCookie(cookies, createSession(db, redeemed.value.id, now));
		}
		redirect(303, '/');
	}
};
