import { redirect } from '@sveltejs/kit';
import { isSafariOnMacOrIpad, platformOf } from '#lib/platform.ts';
import { createSignInCode } from '#lib/server/auth/sign-in-code.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, request }) => {
	if (!locals.user) redirect(303, '/welcome');
	// A first guess at which steps to show, so the right ones are there before scripts run.
	const userAgent = request.headers.get('user-agent');
	return {
		platform: platformOf(userAgent),
		// "Desktop", but one that installs through Safari's own menu, or is really an iPad.
		safariOnMacOrIpad: isSafariOnMacOrIpad(userAgent)
	};
};

export const actions: Actions = {
	/**
	 * Makes a code to type into Catchup where it is signed out: 8 characters, good once and for
	 * 10 minutes. It is only ever shown on this screen, to the person it signs in.
	 */
	code: ({ locals }) => {
		if (!locals.user) redirect(303, '/welcome');
		return createSignInCode(getDb(), locals.user.id, Date.now());
	}
};
