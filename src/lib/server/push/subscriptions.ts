// Which browsers get notifications. One row per browser that turned them on, tied to the person
// and to the session that browser is signed in with: signing out deletes it (`revokeSession`).
//
// An endpoint is a capability: whoever has the address and the two keys can make that phone
// buzz. It is never sent back to any browser and never written to a log.

import { createECDH } from 'node:crypto';
import { and, eq, ne } from 'drizzle-orm';
import type { PushPreferences, SubscriptionState } from '#lib/push/payload.ts';
import type { Db } from '#lib/server/db/open.ts';
import { pushSubscriptions, type PushSubscription } from '#lib/server/db/schema.ts';
import { newId } from '#lib/server/ids.ts';
import { err, ok, type Result } from '#lib/server/result.ts';

/**
 * The push services this server will send to. The server makes an HTTPS request to whatever
 * address a subscription names, so the address must belong to a real push service: without this
 * list a signed-in person could aim those requests (and read their answers, through the test
 * button) at anything the server can reach.
 *
 * An entry is a host name, or a suffix starting with a dot that matches any host ending in it.
 * To add a browser's push service: take the host from the refusal ("This browser's push service,
 * «host», isn't on Catchup's list yet"; the server log has the same line), check it is that
 * browser vendor's push service, and add it here.
 */
export const PUSH_SERVICE_HOSTS: readonly string[] = [
	// Chrome and every Chromium browser that uses Google's service (Samsung Internet, Brave, Opera).
	'fcm.googleapis.com',
	// Firefox.
	'updates.push.services.mozilla.com',
	// Safari on iPhone, iPad and Mac (`web.push.apple.com`).
	'.push.apple.com',
	// Edge (`wns2-par02p.notify.windows.com` and its siblings).
	'.notify.windows.com'
];

const ENDPOINT_MAX_LENGTH = 2048;
/** An uncompressed P-256 public key: 0x04, then two 32-byte coordinates. */
const P256DH_BYTES = 65;
const AUTH_BYTES = 16;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** What a browser hands over when it subscribes: `PushSubscription.toJSON()`, flattened. */
export type SubscriptionKeys = { endpoint: string; p256dh: string; auth: string };

export type { PushPreferences, SubscriptionState } from '#lib/push/payload.ts';

/** The person and the session a request came from. */
export type Caller = { userId: string; sessionId: string };

/** One or more host name labels: what must stand in front of a suffix entry. */
const LABELS = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

export function isPushServiceHost(host: string): boolean {
	return PUSH_SERVICE_HOSTS.some((entry) =>
		entry.startsWith('.')
			? host.endsWith(entry) && LABELS.test(host.slice(0, -entry.length))
			: host === entry
	);
}

/**
 * The one spelling of an endpoint that is stored and looked up: the address as a URL parser
 * writes it back (lower-case scheme and host, no default port, no stray white space). Without
 * it, two spellings of one address would be two subscriptions, and "this one is another
 * person's" could be sidestepped. Something that is not an address is returned as it is (and
 * matches no row).
 */
function canonical(endpoint: string): string {
	try {
		return new URL(endpoint).href;
	} catch {
		return endpoint;
	}
}

/** True for the bytes of a point on the P-256 curve, which is what a browser's key is. */
function isCurvePoint(key: Buffer): boolean {
	try {
		const ours = createECDH('prime256v1');
		ours.generateKeys();
		ours.computeSecret(key);
		return true;
	} catch {
		return false;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The bytes of an unpadded base64url string, or null if it is not one. */
function decode(value: unknown): Buffer | null {
	if (typeof value !== 'string' || value.length > 200 || !BASE64URL.test(value)) return null;
	return Buffer.from(value, 'base64url');
}

/**
 * Checks what a browser sent as its subscription (the JSON of a `PushSubscription`):
 * - `endpoint` is an `https:` address of at most 2048 characters, without credentials or a port,
 *   on one of `PUSH_SERVICE_HOSTS` (`unknown_host` otherwise, naming the host);
 * - `keys.p256dh` is a P-256 public key (65 bytes, a point on the curve: a key that is not one
 *   would make every send fail) and `keys.auth` a 16-byte secret, both in base64url.
 * The endpoint comes back in its canonical spelling.
 */
export function parseSubscription(
	input: unknown
): Result<SubscriptionKeys, 'invalid' | 'unknown_host'> {
	const invalid = (what: string) =>
		err('invalid', `That isn't a push subscription Catchup can use (${what})`);
	if (!isRecord(input)) return invalid('nothing was sent');

	const { endpoint } = input;
	if (typeof endpoint !== 'string' || endpoint === '') return invalid('it has no address');
	if (endpoint.length > ENDPOINT_MAX_LENGTH) return invalid('its address is too long');
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		return invalid('its address is not a web address');
	}
	if (url.protocol !== 'https:') return invalid('its address is not https');
	if (url.username !== '' || url.password !== '' || url.port !== '') {
		return invalid('its address has a login or a port in it');
	}
	if (!isPushServiceHost(url.hostname)) {
		return err(
			'unknown_host',
			`This browser's push service, ${url.hostname}, isn't on Catchup's list yet`
		);
	}

	const keys = isRecord(input.keys) ? input.keys : {};
	const p256dh = decode(keys.p256dh);
	if (!p256dh || p256dh.length !== P256DH_BYTES || p256dh[0] !== 0x04 || !isCurvePoint(p256dh)) {
		return invalid('its public key is not a P-256 key');
	}
	const auth = decode(keys.auth);
	if (!auth || auth.length !== AUTH_BYTES) return invalid('its auth secret is not 16 bytes');

	return ok({ endpoint: url.href, p256dh: keys.p256dh as string, auth: keys.auth as string });
}

function stateOf(row: PushSubscription): SubscriptionState {
	return {
		userId: row.userId,
		notifyNewSlots: row.notifyNewSlots,
		notifyActivity: row.notifyActivity,
		lastSuccessAt: row.lastSuccessAt
	};
}

/**
 * Records that the caller's browser holds `subscription`, and returns its switches.
 *
 * - A new endpoint becomes a row for the caller, with `preferences` (both on by default).
 * - The caller's own endpoint is moved to their current session; its switches stay as stored.
 * - An endpoint recorded for **another person** is never touched: `taken`. (The browser then
 *   drops that subscription and makes a new one; the old row dies when its push service next
 *   answers "gone".)
 * - Any other subscription of this session is deleted: a session is one browser, and a browser
 *   has one subscription.
 *
 * `resendFor` is for a browser sending its subscription again by itself (on every app open),
 * with nobody having tapped anything: the id of the person the browser remembers turning
 * notifications on, or null. Such a re-send may refresh the caller's row, but creates one only
 * for that same person; otherwise `not_subscribed`. So a browser left subscribed by one person
 * never signs the next person up without being asked.
 */
export function saveSubscription(
	db: Db,
	caller: Caller,
	subscription: SubscriptionKeys,
	options: { preferences?: Partial<PushPreferences>; resendFor?: string | null },
	now: number
): Result<SubscriptionState, 'taken' | 'not_subscribed'> {
	const endpoint = canonical(subscription.endpoint);
	return db.transaction(
		(tx) => {
			const existing = tx
				.select()
				.from(pushSubscriptions)
				.where(eq(pushSubscriptions.endpoint, endpoint))
				.get();
			if (existing && existing.userId !== caller.userId) {
				return err('taken', 'This browser is subscribed for another person');
			}
			if (!existing && options.resendFor !== undefined && options.resendFor !== caller.userId) {
				return err('not_subscribed', 'Notifications are not on for you on this device');
			}

			tx.delete(pushSubscriptions)
				.where(
					and(
						eq(pushSubscriptions.sessionId, caller.sessionId),
						ne(pushSubscriptions.endpoint, endpoint)
					)
				)
				.run();

			const row = existing
				? tx
						.update(pushSubscriptions)
						.set({
							sessionId: caller.sessionId,
							p256dh: subscription.p256dh,
							auth: subscription.auth
						})
						.where(eq(pushSubscriptions.id, existing.id))
						.returning()
						.get()
				: tx
						.insert(pushSubscriptions)
						.values({
							id: newId(),
							userId: caller.userId,
							sessionId: caller.sessionId,
							...subscription,
							endpoint,
							notifyNewSlots: options.preferences?.notifyNewSlots ?? true,
							notifyActivity: options.preferences?.notifyActivity ?? true,
							createdAt: now
						})
						.returning()
						.get();
			return ok(stateOf(row));
		},
		{ behavior: 'immediate' }
	);
}

/** This endpoint, in whatever spelling, when it is `userId`'s own. */
function ownRow(userId: string, endpoint: string) {
	return and(
		eq(pushSubscriptions.endpoint, canonical(endpoint)),
		eq(pushSubscriptions.userId, userId)
	);
}

/** The caller's own row for `endpoint`. Nobody else's is ever returned. */
export function findOwnSubscription(
	db: Db,
	userId: string,
	endpoint: string
): PushSubscription | null {
	const row = db.select().from(pushSubscriptions).where(ownRow(userId, endpoint)).get();
	return row ?? null;
}

/** Sets the switches that are given on the caller's own subscription; the other stays. */
export function setPreferences(
	db: Db,
	userId: string,
	endpoint: string,
	preferences: Partial<PushPreferences>
): Result<SubscriptionState, 'not_subscribed'> {
	const own = findOwnSubscription(db, userId, endpoint);
	if (!own) return err('not_subscribed', 'Notifications are not on for you on this device');
	const row = db
		.update(pushSubscriptions)
		.set({
			notifyNewSlots: preferences.notifyNewSlots ?? own.notifyNewSlots,
			notifyActivity: preferences.notifyActivity ?? own.notifyActivity
		})
		.where(eq(pushSubscriptions.id, own.id))
		.returning()
		.get();
	return ok(stateOf(row));
}

/** Deletes the caller's own subscription. True if there was one; another person's stays. */
export function removeSubscription(db: Db, userId: string, endpoint: string): boolean {
	const result = db.delete(pushSubscriptions).where(ownRow(userId, endpoint)).run();
	return result.changes === 1;
}
