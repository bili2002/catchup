import { redirect } from '@sveltejs/kit';
import { platformOf } from '#lib/platform.ts';
import { pushSetup } from '#lib/server/notify.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, request }) => {
	if (!locals.user) redirect(303, '/welcome');
	return {
		/** The key a browser subscribes with (not a secret), or null on a server without keys. */
		publicKey: pushSetup()?.publicKey ?? null,
		// A first guess, for the wording of "how to allow them again"; the browser knows better.
		platform: platformOf(request.headers.get('user-agent'))
	};
};
