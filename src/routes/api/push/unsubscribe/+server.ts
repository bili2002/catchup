import { json } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { removeSubscription } from '#lib/server/push/index.ts';
import { readJsonBody, refuse } from '../request.ts';
import type { RequestHandler } from './$types';

/**
 * Forgets the caller's own subscription. Body: `endpoint`. Answers the same whether there was
 * one or not; another person's subscription is never deleted.
 */
export const POST: RequestHandler = async (event) => {
	const read = await readJsonBody(event);
	if (!read.ok) return read.response;

	const { endpoint } = read.body;
	if (typeof endpoint !== 'string') {
		return refuse(400, 'invalid', 'Send the subscription address');
	}
	removeSubscription(getDb(), read.caller.userId, endpoint);
	return json({ ok: true });
};
