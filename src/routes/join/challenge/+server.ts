import { error, json } from '@sveltejs/kit';
import { ALTCHA_HMAC_KEY } from '$app/env/private';
import { createSignUpChallenge, proofKey } from '#lib/server/accounts/sign-up-proof.ts';
import type { RequestHandler } from './$types';

// Public to the route guard (`/join/`): the sign-up page's widget asks here, signed out. Nothing
// is stored and nothing about anybody is read, so it needs no session and no limit.

/** A new challenge for the sign-up form's bot check. 503 while sign-up is closed (no key). */
export const GET: RequestHandler = async () => {
	const key = proofKey(ALTCHA_HMAC_KEY);
	if (!key) error(503, 'Sign-up is closed');
	return json(await createSignUpChallenge(key, Date.now()), {
		headers: { 'cache-control': 'no-store' }
	});
};
