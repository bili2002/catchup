import { json } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { pushSetup } from '#lib/server/notify.ts';
import { deliver, findOwnSubscription, testMessage } from '#lib/server/push/index.ts';
import { allow } from '#lib/server/rate-limit.ts';
import { notConfigured, readJsonBody, refuse } from '../request.ts';
import type { RequestHandler } from './$types';

const TESTS_PER_MINUTE = 5;
/** A test is about now: a phone that is off need not get it later. */
const TEST_TTL_SECONDS = 60;

/**
 * Sends a test notification to the caller's own subscription and waits for the push service's
 * answer, which is the response: a `Delivery` (`ok`, the push service's `host`, its `status`,
 * and on a failure its `reason` and whether the subscription was `removed`), plus
 * `lastSuccessAt` when it was accepted. Body: `endpoint`.
 *
 * A refusal by the push service is still a 200 here: the request to this server worked, and the
 * page shows what the push service said. 404 `not_subscribed` when the caller has no such
 * subscription; 429 after 5 tests in a minute.
 */
export const POST: RequestHandler = async (event) => {
	const read = await readJsonBody(event);
	if (!read.ok) return read.response;
	const push = pushSetup();
	if (!push) return notConfigured();

	const { endpoint } = read.body;
	if (typeof endpoint !== 'string') {
		return refuse(400, 'invalid', 'Send the subscription address');
	}
	const now = Date.now();
	if (!allow(`push-test:${read.caller.userId}`, TESTS_PER_MINUTE, 60_000, now)) {
		return refuse(429, 'too_many', 'That is a lot of tests. Try again in a minute');
	}
	const db = getDb();
	const row = findOwnSubscription(db, read.caller.userId, endpoint);
	if (!row) return refuse(404, 'not_subscribed', 'Notifications are not on for you on this device');

	const delivery = await deliver(
		db,
		push.sender,
		row,
		testMessage(event.locals.tz, now),
		{ label: 'test', ttlSeconds: TEST_TTL_SECONDS },
		now
	);
	return json(delivery.ok ? { ...delivery, lastSuccessAt: now } : delivery);
};
