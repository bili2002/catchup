import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { revokeSession } from '#lib/server/auth/index.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { pushSubscriptions } from '#lib/server/db/schema.ts';
import { signedIn, subscriptionKeys } from '#lib/server/push/fixtures.ts';
import {
	findOwnSubscription,
	isPushServiceHost,
	parseSubscription,
	removeSubscription,
	saveSubscription,
	setPreferences
} from '#lib/server/push/subscriptions.ts';

const NOW = Date.UTC(2026, 10, 27, 12, 0);

/** What a browser posts: the JSON of its `PushSubscription`. */
function posted(keys = subscriptionKeys()) {
	return { endpoint: keys.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

function rows(db: Db) {
	return db.select().from(pushSubscriptions).all();
}

describe('parseSubscription', () => {
	it("accepts a browser's subscription and flattens it", () => {
		const keys = subscriptionKeys();
		expect(parseSubscription({ ...posted(keys), expirationTime: null })).toEqual({
			ok: true,
			value: keys
		});
	});

	it('accepts the push services of Chrome, Firefox, Safari and Edge', () => {
		for (const host of [
			'fcm.googleapis.com',
			'updates.push.services.mozilla.com',
			'web.push.apple.com',
			'wns2-par02p.notify.windows.com'
		]) {
			expect(parseSubscription(posted(subscriptionKeys(host))).ok).toBe(true);
		}
	});

	it('refuses a host that is not a push service, and names it', () => {
		const parsed = parseSubscription(posted(subscriptionKeys('push.example.org')));
		expect(parsed).toEqual({
			ok: false,
			error: {
				code: 'unknown_host',
				message: "This browser's push service, push.example.org, isn't on Catchup's list yet"
			}
		});
	});

	it('is not fooled by a host that only looks like a push service', () => {
		expect(isPushServiceHost('web.push.apple.com')).toBe(true);
		for (const host of [
			'push.apple.com.example.org',
			'evilpush.apple.com',
			'fcm.googleapis.com.example.org',
			'notfcm.googleapis.com',
			'fcm.googleapis.com.',
			// A suffix entry needs a real name in front of it.
			'.push.apple.com',
			'..push.apple.com',
			'a..push.apple.com',
			'localhost',
			'100.102.96.122'
		]) {
			expect(isPushServiceHost(host), host).toBe(false);
		}
	});

	it('gives every spelling of one address back as the same one', () => {
		const keys = subscriptionKeys('web.push.apple.com');
		const rest = keys.endpoint.slice('https://web.push.apple.com'.length);
		for (const spelling of [
			` ${keys.endpoint} `,
			`\t${keys.endpoint}\n`,
			`HTTPS://Web.Push.Apple.COM${rest}`,
			`https://web.push.apple.com:443${rest}`,
			`https://web.pu\nsh.apple.com${rest}`
		]) {
			const parsed = parseSubscription(posted({ ...keys, endpoint: spelling }));
			expect(parsed.ok && parsed.value.endpoint, JSON.stringify(spelling)).toBe(keys.endpoint);
		}
		expect(
			parseSubscription(posted({ ...keys, endpoint: 'https://.push.apple.com/a' }))
		).toMatchObject({
			ok: false,
			error: { code: 'unknown_host' }
		});
	});

	it('refuses an address that is not plain https on the default port', () => {
		const keys = subscriptionKeys();
		const path = new URL(keys.endpoint).pathname;
		for (const endpoint of [
			`http://fcm.googleapis.com${path}`,
			`https://user:secret@fcm.googleapis.com${path}`,
			`https://fcm.googleapis.com:8443${path}`,
			'fcm.googleapis.com',
			'',
			`https://fcm.googleapis.com/${'a'.repeat(2048)}`
		]) {
			const parsed = parseSubscription(posted({ ...keys, endpoint }));
			expect(parsed.ok, endpoint.slice(0, 60)).toBe(false);
			expect(!parsed.ok && parsed.error.code).toBe('invalid');
		}
	});

	it('refuses keys of the wrong size or shape, and anything that is not a subscription', () => {
		const keys = subscriptionKeys();
		const bad = [
			posted({ ...keys, p256dh: keys.p256dh.slice(4) }),
			// 65 bytes, but not an uncompressed point.
			posted({ ...keys, p256dh: Buffer.alloc(65, 2).toString('base64url') }),
			// The right shape, and not a point on the curve: every send to it would throw.
			posted({
				...keys,
				p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url')
			}),
			posted({ ...keys, auth: keys.auth.slice(2) }),
			posted({ ...keys, auth: `${keys.auth.slice(0, -1)}+` }),
			{ endpoint: keys.endpoint },
			{ endpoint: keys.endpoint, keys: { p256dh: 7, auth: null } },
			{ endpoint: 42, keys: posted(keys).keys },
			null,
			'subscription',
			[posted(keys)]
		];
		for (const input of bad) {
			const parsed = parseSubscription(input);
			expect(!parsed.ok && parsed.error.code, JSON.stringify(input).slice(0, 80)).toBe('invalid');
		}
	});
});

describe('saveSubscription', () => {
	let db: Db;
	beforeEach(() => {
		db = createTestDb();
	});

	it('records a new subscription for the person and their session, both switches on', () => {
		const ana = insertUser(db, { displayName: 'Ana' });
		const caller = signedIn(db, ana, NOW);
		const keys = subscriptionKeys();

		const saved = saveSubscription(db, caller, keys, {}, NOW);

		expect(saved).toEqual({
			ok: true,
			value: { userId: ana.id, notifyNewSlots: true, notifyActivity: true, lastSuccessAt: null }
		});
		expect(rows(db)).toEqual([
			expect.objectContaining({ ...keys, ...caller, createdAt: NOW, failureCount: 0 })
		]);
	});

	it('takes the switches a browser remembers, for a new row only', () => {
		const ana = insertUser(db, { displayName: 'Ana' });
		const caller = signedIn(db, ana, NOW);
		const keys = subscriptionKeys();

		const first = saveSubscription(
			db,
			caller,
			keys,
			{ preferences: { notifyNewSlots: false } },
			NOW
		);
		expect(first.ok && first.value).toMatchObject({ notifyNewSlots: false, notifyActivity: true });

		// Sent again with other switches: what is stored stays.
		const again = saveSubscription(
			db,
			caller,
			keys,
			{ preferences: { notifyNewSlots: true, notifyActivity: false } },
			NOW + 1
		);
		expect(again.ok && again.value).toMatchObject({ notifyNewSlots: false, notifyActivity: true });
		expect(rows(db)).toHaveLength(1);
	});

	it("moves the person's own subscription to the session they are signed in with now", () => {
		const ana = insertUser(db, { displayName: 'Ana' });
		const before = signedIn(db, ana, NOW);
		const keys = subscriptionKeys();
		saveSubscription(db, before, keys, {}, NOW);
		setPreferences(db, ana.id, keys.endpoint, { notifyActivity: false });

		const after = signedIn(db, ana, NOW + 1);
		const saved = saveSubscription(db, after, keys, {}, NOW + 1);

		expect(saved.ok && saved.value.notifyActivity).toBe(false);
		expect(rows(db)).toEqual([
			expect.objectContaining({ sessionId: after.sessionId, createdAt: NOW })
		]);
	});

	it("never touches another person's subscription, whatever is sent with its address", () => {
		const ana = insertUser(db, { displayName: 'Ana' });
		const bob = insertUser(db, { displayName: 'Bob' });
		const keys = subscriptionKeys();
		saveSubscription(db, signedIn(db, ana, NOW), keys, {}, NOW);
		const stored = rows(db);

		const other = subscriptionKeys();
		const stolen = saveSubscription(
			db,
			signedIn(db, bob, NOW),
			{ endpoint: keys.endpoint, p256dh: other.p256dh, auth: other.auth },
			{ preferences: { notifyNewSlots: false, notifyActivity: false } },
			NOW + 1
		);

		expect(stolen).toEqual({
			ok: false,
			error: { code: 'taken', message: 'This browser is subscribed for another person' }
		});
		expect(rows(db)).toEqual(stored);
	});

	it('knows an address in another spelling: still one row, and still taken for anyone else', () => {
		const ana = insertUser(db, { displayName: 'Ana' });
		const bob = insertUser(db, { displayName: 'Bob' });
		const caller = signedIn(db, ana, NOW);
		const keys = subscriptionKeys();
		saveSubscription(db, caller, keys, {}, NOW);
		const shouted = keys.endpoint.replace(
			'https://fcm.googleapis.com',
			'HTTPS://FCM.GoogleApis.com:443'
		);
		const padded = ` ${keys.endpoint}\n`;

		for (const endpoint of [shouted, padded]) {
			expect(
				saveSubscription(db, signedIn(db, bob, NOW), { ...keys, endpoint }, {}, NOW)
			).toMatchObject({
				ok: false,
				error: { code: 'taken' }
			});
			expect(saveSubscription(db, caller, { ...keys, endpoint }, {}, NOW).ok).toBe(true);
			expect(findOwnSubscription(db, ana.id, endpoint)?.endpoint).toBe(keys.endpoint);
			expect(findOwnSubscription(db, bob.id, endpoint)).toBeNull();
		}
		expect(rows(db)).toEqual([
			expect.objectContaining({ userId: ana.id, endpoint: keys.endpoint })
		]);

		expect(setPreferences(db, ana.id, shouted, { notifyActivity: false }).ok).toBe(true);
		expect(removeSubscription(db, bob.id, padded)).toBe(false);
		expect(removeSubscription(db, ana.id, padded)).toBe(true);
		expect(rows(db)).toEqual([]);
	});

	it('keeps one subscription per session: a new address replaces the old one', () => {
		const ana = insertUser(db, { displayName: 'Ana' });
		const phone = signedIn(db, ana, NOW);
		const laptop = signedIn(db, ana, NOW);
		const onLaptop = subscriptionKeys();
		saveSubscription(db, laptop, onLaptop, {}, NOW);
		saveSubscription(db, phone, subscriptionKeys(), {}, NOW);

		const renewed = subscriptionKeys();
		saveSubscription(db, phone, renewed, {}, NOW + 1);

		expect(
			rows(db)
				.map((row) => row.endpoint)
				.sort()
		).toEqual([onLaptop.endpoint, renewed.endpoint].sort());
	});

	describe('sent again by the browser itself (`resendFor`)', () => {
		it("refreshes the person's own row", () => {
			const ana = insertUser(db, { displayName: 'Ana' });
			const keys = subscriptionKeys();
			saveSubscription(db, signedIn(db, ana, NOW), keys, {}, NOW);
			const later = signedIn(db, ana, NOW + 1);

			// Even a browser that forgot who turned notifications on: the row says it.
			const saved = saveSubscription(db, later, keys, { resendFor: null }, NOW + 1);

			expect(saved.ok).toBe(true);
			expect(rows(db)[0].sessionId).toBe(later.sessionId);
		});

		it('restores a row that is gone when the browser remembers this same person', () => {
			const ana = insertUser(db, { displayName: 'Ana' });
			const caller = signedIn(db, ana, NOW);

			const saved = saveSubscription(
				db,
				caller,
				subscriptionKeys(),
				{ resendFor: ana.id, preferences: { notifyNewSlots: false } },
				NOW
			);

			expect(saved.ok && saved.value.notifyNewSlots).toBe(false);
			expect(rows(db)).toHaveLength(1);
		});

		it('signs nobody up who did not ask: another person on a browser left subscribed', () => {
			const ana = insertUser(db, { displayName: 'Ana' });
			const bob = insertUser(db, { displayName: 'Bob' });
			// Ana turned notifications on in this browser and signed out; Bob signed in.
			const keys = subscriptionKeys();
			const anas = signedIn(db, ana, NOW);
			saveSubscription(db, anas, keys, {}, NOW);
			revokeSession(db, anas.sessionId, NOW);
			expect(rows(db)).toEqual([]);
			const bobs = signedIn(db, bob, NOW);

			for (const resendFor of [ana.id, null]) {
				expect(saveSubscription(db, bobs, keys, { resendFor }, NOW + 1)).toEqual({
					ok: false,
					error: {
						code: 'not_subscribed',
						message: 'Notifications are not on for you on this device'
					}
				});
			}
			expect(rows(db)).toEqual([]);

			// Until Bob turns them on himself.
			expect(saveSubscription(db, bobs, keys, {}, NOW + 2).ok).toBe(true);
			expect(rows(db)).toEqual([expect.objectContaining({ userId: bob.id })]);
		});
	});
});

describe('setPreferences, findOwnSubscription and removeSubscription', () => {
	let db: Db;
	beforeEach(() => {
		db = createTestDb();
	});

	it('change one switch and leave the other', () => {
		const ana = insertUser(db, { displayName: 'Ana' });
		const keys = subscriptionKeys();
		saveSubscription(db, signedIn(db, ana, NOW), keys, {}, NOW);

		const changed = setPreferences(db, ana.id, keys.endpoint, { notifyNewSlots: false });

		expect(changed.ok && changed.value).toMatchObject({
			notifyNewSlots: false,
			notifyActivity: true
		});
		expect(rows(db)[0]).toMatchObject({ notifyNewSlots: false, notifyActivity: true });
	});

	it("reach only the person's own subscription", () => {
		const ana = insertUser(db, { displayName: 'Ana' });
		const bob = insertUser(db, { displayName: 'Bob' });
		const keys = subscriptionKeys();
		saveSubscription(db, signedIn(db, ana, NOW), keys, {}, NOW);
		const stored = rows(db);

		expect(findOwnSubscription(db, bob.id, keys.endpoint)).toBeNull();
		expect(setPreferences(db, bob.id, keys.endpoint, { notifyActivity: false })).toEqual({
			ok: false,
			error: { code: 'not_subscribed', message: 'Notifications are not on for you on this device' }
		});
		expect(removeSubscription(db, bob.id, keys.endpoint)).toBe(false);
		expect(rows(db)).toEqual(stored);

		expect(findOwnSubscription(db, ana.id, keys.endpoint)?.id).toBe(stored[0].id);
		expect(removeSubscription(db, ana.id, keys.endpoint)).toBe(true);
		expect(removeSubscription(db, ana.id, keys.endpoint)).toBe(false);
		expect(rows(db)).toEqual([]);
	});

	it('signing out deletes the subscription of that session only', () => {
		const ana = insertUser(db, { displayName: 'Ana' });
		const phone = signedIn(db, ana, NOW);
		const laptop = signedIn(db, ana, NOW);
		saveSubscription(db, phone, subscriptionKeys(), {}, NOW);
		saveSubscription(db, laptop, subscriptionKeys(), {}, NOW);

		revokeSession(db, phone.sessionId, NOW + 1);

		expect(
			db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, ana.id)).all()
		).toEqual([expect.objectContaining({ sessionId: laptop.sessionId })]);
	});
});
