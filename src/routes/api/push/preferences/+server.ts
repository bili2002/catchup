import { json } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { setPreferences } from '#lib/server/push/index.ts';
import { readJsonBody, refuse, switchesIn } from '../request.ts';
import type { RequestHandler } from './$types';

/**
 * Sets one or both switches on the caller's own subscription. Body: `endpoint`, and
 * `notifyNewSlots` and/or `notifyActivity`. 404 `not_subscribed` when the caller has no
 * subscription with that address (another person's is never changed).
 */
export const POST: RequestHandler = async (event) => {
	const read = await readJsonBody(event);
	if (!read.ok) return read.response;

	const { endpoint } = read.body;
	const switches = switchesIn(read.body);
	if (typeof endpoint !== 'string' || Object.keys(switches).length === 0) {
		return refuse(400, 'invalid', 'Send the subscription address and a switch to set');
	}
	const changed = setPreferences(getDb(), read.caller.userId, endpoint, switches);
	if (!changed.ok) return refuse(404, changed.error.code, changed.error.message);
	return json(changed.value);
};
