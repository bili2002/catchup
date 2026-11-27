// Test helpers for push: subscriptions that look like a browser's, and a sender that answers as
// a push service would without any network. Not for application code.

import { createECDH, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { WebPushError } from 'web-push';
import type { PushPayload } from '#lib/push/payload.ts';
import { createSession } from '#lib/server/auth/index.ts';
import type { Db } from '#lib/server/db/open.ts';
import { sessions, type PushSubscription, type User } from '#lib/server/db/schema.ts';
import { hashToken } from '#lib/server/ids.ts';
import type { SendOptions, Sender } from '#lib/server/push/send.ts';
import {
	findOwnSubscription,
	saveSubscription,
	type Caller,
	type PushPreferences,
	type SubscriptionKeys
} from '#lib/server/push/subscriptions.ts';

/** What a browser's `PushSubscription.toJSON()` holds, with real key sizes and a random address. */
export function subscriptionKeys(host = 'fcm.googleapis.com'): SubscriptionKeys {
	const pair = createECDH('prime256v1');
	pair.generateKeys();
	return {
		endpoint: `https://${host}/fcm/send/${randomBytes(24).toString('base64url')}`,
		p256dh: pair.getPublicKey().toString('base64url'),
		auth: randomBytes(16).toString('base64url')
	};
}

/** A new session for `user`, as a browser that signed in has. */
export function signedIn(db: Db, user: User, now: number = Date.now()): Caller {
	const token = createSession(db, user.id, now);
	const session = db
		.select()
		.from(sessions)
		.where(eq(sessions.tokenHash, hashToken(token)))
		.get();
	return { userId: user.id, sessionId: session!.id };
}

/** One more browser of `user` with notifications on: a session and its subscription. */
export function insertSubscription(
	db: Db,
	user: User,
	preferences: Partial<PushPreferences> = {},
	now: number = Date.now()
): PushSubscription {
	const keys = subscriptionKeys();
	const saved = saveSubscription(db, signedIn(db, user, now), keys, { preferences }, now);
	if (!saved.ok) throw new Error(saved.error.message);
	return findOwnSubscription(db, user.id, keys.endpoint)!;
}

/** A push service's refusal, as web-push reports it. */
export function refusal(status: number, body: string, endpoint: string): WebPushError {
	return new WebPushError('Received unexpected response code', status, {}, body, endpoint);
}

export type Sent = { endpoint: string; payload: PushPayload; options: SendOptions };

/**
 * A sender that keeps what it was asked to send in `sent` and answers 201, or what `answer`
 * says for that endpoint: a status to accept with, or an error to reject with.
 */
export function fakeSender(answer: (endpoint: string) => number | Error = () => 201): {
	sender: Sender;
	sent: Sent[];
} {
	const sent: Sent[] = [];
	const sender: Sender = (to, payload, options) => {
		sent.push({ endpoint: to.endpoint, payload: JSON.parse(payload) as PushPayload, options });
		const answered = answer(to.endpoint);
		return typeof answered === 'number'
			? Promise.resolve({ statusCode: answered })
			: Promise.reject(answered);
	};
	return { sender, sent };
}
