// The answer to an Add: on Friends (a typed username) and on a short link's page (`/@<username>`).
// Route glue, like `notify.ts`: it reads the connection and rings the notification hooks.

import { fail } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import {
	NOW_FRIENDS,
	REQUEST_SENT,
	sendRequest,
	type SendErrorCode
} from '#lib/server/friends/requests.ts';
import { notifyFriendRequest, notifyRequestAccepted } from '#lib/server/notify.ts';

const REFUSAL_STATUS: Record<SendErrorCode, number> = {
	no_one: 404,
	self: 400,
	already_friends: 409,
	too_many_lookups: 429,
	too_many_pending: 429
};

/**
 * `meId` asks the person with the username in `typed` to be friends (`sendRequest`). Answers
 * `{ add: { outcome, message } }`, or a refusal `fail(status, { add: { code, message, ...extra } })`:
 * `extra` is what the caller's page needs back with a refusal (Friends: the text as typed).
 */
export function addFriendAction<Extra extends object>(meId: string, typed: string, extra: Extra) {
	const sent = sendRequest(getDb(), meId, typed, Date.now());
	if (!sent.ok) {
		const { code, message } = sent.error;
		return fail(REFUSAL_STATUS[code], { add: { code, message, ...extra } });
	}
	if (sent.value.kind === 'friends') {
		notifyRequestAccepted(meId, sent.value.withId);
		return { add: { outcome: 'friends' as const, message: NOW_FRIENDS } };
	}
	if (sent.value.notify) notifyFriendRequest(meId, sent.value.toId);
	return { add: { outcome: 'sent' as const, message: REQUEST_SENT } };
}
