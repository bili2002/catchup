import { describe, expect, it } from 'vitest';
import {
	createDeviceLink,
	peekDeviceLink,
	redeemDeviceLink
} from '#lib/server/auth/device-links.ts';
import {
	createSession,
	getUserBySessionToken,
	revokeSession,
	SESSION_TOUCH_INTERVAL_MS,
	touchSession
} from '#lib/server/auth/sessions.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { deviceLinks, pushSubscriptions, sessions } from '#lib/server/db/schema.ts';
import { hashToken, newId } from '#lib/server/ids.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);

function subscribe(db: Db, userId: string, sessionId: string) {
	db.insert(pushSubscriptions)
		.values({
			id: newId(),
			userId,
			sessionId,
			endpoint: `https://push.example/${newId()}`,
			p256dh: 'key',
			auth: 'auth',
			createdAt: NOW
		})
		.run();
}

describe('sessions', () => {
	it('creates a session and finds its person by the token', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const token = createSession(db, ana.id, NOW);

		expect(Buffer.from(token, 'base64url')).toHaveLength(32);
		const found = getUserBySessionToken(db, token);
		expect(found?.user).toEqual(ana);
		expect(found?.session).toMatchObject({
			userId: ana.id,
			createdAt: NOW,
			lastSeenAt: NOW,
			revokedAt: null
		});
	});

	it('stores only the hash of the token', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const token = createSession(db, ana.id, NOW);
		const [row] = db.select().from(sessions).all();

		expect(row.tokenHash).toBe(hashToken(token));
		expect(JSON.stringify(row)).not.toContain(token);
	});

	it('knows nothing about a made-up token, or about the hash used as a token', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const token = createSession(db, ana.id, NOW);
		expect(getUserBySessionToken(db, 'made-up')).toBeNull();
		expect(getUserBySessionToken(db, hashToken(token))).toBeNull();
	});

	it('gives each session its own token', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const one = createSession(db, ana.id, NOW);
		const two = createSession(db, ana.id, NOW);
		expect(one).not.toBe(two);
		expect(getUserBySessionToken(db, one)?.session.id).not.toBe(
			getUserBySessionToken(db, two)?.session.id
		);
	});

	it('revokes one session, leaving the others signed in', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const phone = createSession(db, ana.id, NOW);
		const laptop = createSession(db, ana.id, NOW);
		const phoneSession = getUserBySessionToken(db, phone)!.session;

		revokeSession(db, phoneSession.id, NOW + 5);
		revokeSession(db, phoneSession.id, NOW + 99);

		expect(getUserBySessionToken(db, phone)).toBeNull();
		expect(getUserBySessionToken(db, laptop)?.user.id).toBe(ana.id);
		const rows = db.select().from(sessions).all();
		expect(rows.find((row) => row.id === phoneSession.id)?.revokedAt).toBe(NOW + 5);
	});

	it("deletes the revoked session's push subscriptions and no others", () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const phone = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		const laptop = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		subscribe(db, ana.id, phone.id);
		subscribe(db, ana.id, laptop.id);

		revokeSession(db, phone.id, NOW);

		const left = db.select().from(pushSubscriptions).all();
		expect(left.map((row) => row.sessionId)).toEqual([laptop.id]);
	});

	it("deletes the unused sign-in links the revoked session made, and nobody else's", () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const phone = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		const laptop = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		const day = 24 * 60 * 60 * 1000;
		const fromPhone = createDeviceLink(db, ana.id, { ttlMs: day, sessionId: phone.id }, NOW);
		const usedFromPhone = createDeviceLink(db, ana.id, { ttlMs: day, sessionId: phone.id }, NOW);
		const fromLaptop = createDeviceLink(db, ana.id, { ttlMs: day, sessionId: laptop.id }, NOW);
		const fromSettings = createDeviceLink(db, ana.id, { ttlMs: day }, NOW);
		redeemDeviceLink(db, usedFromPhone, NOW);

		revokeSession(db, phone.id, NOW + 1);

		expect(peekDeviceLink(db, fromPhone, NOW + 2)).toBeNull();
		expect(redeemDeviceLink(db, fromPhone, NOW + 2)).toBeNull();
		expect(peekDeviceLink(db, fromLaptop, NOW + 2)).toBe('Ana');
		expect(peekDeviceLink(db, fromSettings, NOW + 2)).toBe('Ana');
		// The used one stays as a record until the hourly cleanup takes it.
		expect(db.select().from(deviceLinks).all()).toHaveLength(3);
	});

	it('moves last_seen_at forward at most once per hour', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const token = createSession(db, ana.id, NOW);
		const { id } = getUserBySessionToken(db, token)!.session;

		expect(touchSession(db, id, NOW + SESSION_TOUCH_INTERVAL_MS - 1)).toBe(false);
		expect(getUserBySessionToken(db, token)?.session.lastSeenAt).toBe(NOW);

		const later = NOW + SESSION_TOUCH_INTERVAL_MS;
		expect(touchSession(db, id, later)).toBe(true);
		expect(touchSession(db, id, later + 1)).toBe(false);
		expect(getUserBySessionToken(db, token)?.session.lastSeenAt).toBe(later);
	});

	it('does not touch a revoked session', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const { id } = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		revokeSession(db, id, NOW);
		expect(touchSession(db, id, NOW + 2 * SESSION_TOUCH_INTERVAL_MS)).toBe(false);
	});
});
