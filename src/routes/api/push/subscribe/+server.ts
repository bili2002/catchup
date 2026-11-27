import { json } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { pushSetup } from '#lib/server/notify.ts';
import { parseSubscription, saveSubscription } from '#lib/server/push/index.ts';
import { notConfigured, readJsonBody, refuse, switchesIn } from '../request.ts';
import type { RequestHandler } from './$types';

/**
 * Records this browser's push subscription for the signed-in person and answers with its
 * switches. Body: the JSON of a `PushSubscription` (`endpoint`, `keys.p256dh`, `keys.auth`), and
 * optionally the switches a new row should start with (`notifyNewSlots`, `notifyActivity`).
 *
 * The page sends it when the person turns notifications on. The app also sends it by itself
 * every time it opens, with `resend: true` and `turnedOnBy` (the id of the person this browser
 * remembers turning them on, or null): such a re-send only refreshes, or restores for that same
 * person; it never signs up whoever happens to be signed in now.
 *
 * 409 `taken` when the subscription belongs to another person, 404 `not_subscribed` when a
 * re-send found nothing of the caller's to refresh, 400 `unknown_host` (naming the host) when the
 * browser's push service is not one this server sends to.
 */
export const POST: RequestHandler = async (event) => {
	const read = await readJsonBody(event);
	if (!read.ok) return read.response;
	if (!pushSetup()) return notConfigured();

	const parsed = parseSubscription(read.body);
	if (!parsed.ok) {
		// Somebody's browser cannot be served until its push service is added to the list.
		if (parsed.error.code === 'unknown_host') console.error(`[push] ${parsed.error.message}`);
		return refuse(400, parsed.error.code, parsed.error.message);
	}

	const { resend, turnedOnBy } = read.body;
	const saved = saveSubscription(
		getDb(),
		read.caller,
		parsed.value,
		{
			preferences: switchesIn(read.body),
			...(resend === true ? { resendFor: typeof turnedOnBy === 'string' ? turnedOnBy : null } : {})
		},
		Date.now()
	);
	if (!saved.ok) {
		return refuse(saved.error.code === 'taken' ? 409 : 404, saved.error.code, saved.error.message);
	}
	return json(saved.value);
};
