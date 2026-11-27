// Handing one notification to one browser's push service, and keeping the subscription's row
// honest about how that went.

import { eq, sql } from 'drizzle-orm';
import { sendNotification } from 'web-push';
import type { PushPayload } from '#lib/push/payload.ts';
import type { Db } from '#lib/server/db/open.ts';
import { pushSubscriptions, type PushSubscription } from '#lib/server/db/schema.ts';
import type { Vapid } from '#lib/server/push/vapid.ts';

/** How long a push service may stay silent before the request is given up. */
const SEND_TIMEOUT_MS = 10_000;
const REASON_MAX_LENGTH = 200;

export type SendOptions = {
	/** How long the push service keeps the message for a phone that is off or out of reach. */
	ttlSeconds: number;
	/**
	 * Messages with the same topic replace each other while they wait at the push service: only
	 * the latest news about a slot reaches a phone that was off. At most 32 base64url characters.
	 */
	topic?: string;
};

/**
 * Sends one message to one subscription. Resolves with the push service's status when it took
 * the message (2xx); rejects with web-push's `WebPushError` (which has `statusCode` and `body`)
 * when it refused, or with the network's error when it never answered. Tests pass their own.
 */
export type Sender = (
	to: { endpoint: string; keys: { p256dh: string; auth: string } },
	payload: string,
	options: SendOptions
) => Promise<{ statusCode: number }>;

/** The real sender. Every message is urgent: it is about a call that is on, or off, soon. */
export function createSender(vapid: Vapid): Sender {
	return (to, payload, options) =>
		sendNotification(to, payload, {
			vapidDetails: vapid,
			TTL: options.ttlSeconds,
			urgency: 'high',
			timeout: SEND_TIMEOUT_MS,
			...(options.topic ? { topic: options.topic } : {})
		});
}

/**
 * How one send ended. `host` is the push service's host name (never the rest of the address).
 * `status` is what it answered, or null when it did not answer at all; `reason` is its own
 * explanation, or the network error. `removed` says the subscription was deleted because the
 * push service called it gone.
 */
export type Delivery =
	| { ok: true; host: string; status: number }
	| { ok: false; host: string; status: number | null; reason: string; removed: boolean };

function hostOf(endpoint: string): string {
	try {
		return new URL(endpoint).hostname;
	} catch {
		return 'an unreadable address';
	}
}

function field(value: unknown, name: string): unknown {
	return typeof value === 'object' && value !== null
		? (value as Record<string, unknown>)[name]
		: undefined;
}

/**
 * A push service's refusal in a few words. They answer in JSON more often than not
 * (`{"reason":"BadJwtToken"}`, `{"error":{"message":…}}`, `{"message":…}`); anything else is
 * taken as text with its markup removed.
 */
function sayingOf(body: string): string {
	try {
		const parsed: unknown = JSON.parse(body);
		const said = [
			field(parsed, 'reason'),
			field(field(parsed, 'error'), 'message'),
			field(parsed, 'message'),
			field(parsed, 'error')
		].find((value) => typeof value === 'string' && value !== '');
		if (typeof said === 'string') return said;
	} catch {
		// Not JSON.
	}
	return body.replace(/<[^>]*>/g, ' ');
}

/**
 * Why a send failed, safe to log and to show: one line, at most 200 characters, and with the
 * subscription's address (and the token at its end) blanked out should the push service or the
 * network error have quoted it.
 */
function reasonOf(error: unknown, endpoint: string): string {
	const body = field(error, 'body');
	const code = field(error, 'code');
	const message = error instanceof Error ? error.message : String(error);
	let reason =
		typeof field(error, 'statusCode') === 'number'
			? sayingOf(typeof body === 'string' ? body : '')
			: typeof code === 'string' && !message.includes(code)
				? `${code} ${message}`
				: message;
	const token = endpoint.slice(endpoint.lastIndexOf('/') + 1);
	reason = reason.replaceAll(endpoint, '[address]');
	if (token.length >= 16) reason = reason.replaceAll(token, '[token]');
	reason = reason.replace(/\s+/g, ' ').trim();
	return reason.length > REASON_MAX_LENGTH ? `${reason.slice(0, REASON_MAX_LENGTH)}…` : reason;
}

/**
 * Sends `payload` to the browser behind `row` and records the outcome on the row:
 * - accepted → `last_success_at` is `now` and `failure_count` goes back to 0;
 * - 404 or 410 ("no such subscription", "gone") → the row is deleted;
 * - any other refusal, a timeout, or no answer → `failure_count` goes up by one.
 *
 * A failure is logged with what it was about (`label`), the row's id, the push service's host,
 * its status and its reason. Never the endpoint, never a key.
 *
 * Does not reject because a send failed: the `Delivery` says how it went. (A broken database
 * still throws.)
 */
export async function deliver(
	db: Db,
	sender: Sender,
	row: PushSubscription,
	payload: PushPayload,
	options: SendOptions & { label: string },
	now: number
): Promise<Delivery> {
	const host = hostOf(row.endpoint);
	const { label, ...sendOptions } = options;
	const thisRow = eq(pushSubscriptions.id, row.id);

	let failure: unknown;
	let accepted: number | null = null;
	try {
		const answer = await sender(
			{ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
			JSON.stringify(payload),
			sendOptions
		);
		accepted = answer.statusCode;
	} catch (error) {
		failure = error;
	}

	if (accepted !== null) {
		db.update(pushSubscriptions).set({ lastSuccessAt: now, failureCount: 0 }).where(thisRow).run();
		return { ok: true, host, status: accepted };
	}

	const statusCode = field(failure, 'statusCode');
	const status = typeof statusCode === 'number' ? statusCode : null;
	const reason = reasonOf(failure, row.endpoint);
	const removed = status === 404 || status === 410;
	if (removed) {
		db.delete(pushSubscriptions).where(thisRow).run();
	} else {
		db.update(pushSubscriptions)
			.set({ failureCount: sql`${pushSubscriptions.failureCount} + 1` })
			.where(thisRow)
			.run();
	}
	console.error(
		`[push] ${label}: subscription ${row.id} at ${host} failed: ` +
			`${status ?? 'no answer'}${reason ? ` ${reason}` : ''}` +
			(removed ? ' (subscription removed)' : '')
	);
	return { ok: false, host, status, reason, removed };
}
