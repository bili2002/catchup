import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	createDeviceLink,
	deleteUnusedDeviceLinks,
	peekDeviceLink,
	peekDeviceLinkUser,
	redeemDeviceLink,
	SHORT_CODE_ALPHABET
} from '#lib/server/auth/device-links.ts';
import { createSession, getUserBySessionToken } from '#lib/server/auth/sessions.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { deviceLinks, sessions } from '#lib/server/db/schema.ts';
import { hashToken } from '#lib/server/ids.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const MINUTE = 60 * 1000;

describe('device links', () => {
	it('signs in the person who made the link, once', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		insertUser(db, { displayName: 'Bob' }, NOW);
		const token = createDeviceLink(db, ana.id, { ttlMs: 15 * MINUTE }, NOW);

		expect(redeemDeviceLink(db, token, NOW + MINUTE)).toEqual(ana);
		expect(redeemDeviceLink(db, token, NOW + MINUTE)).toBeNull();
		expect(peekDeviceLink(db, token, NOW + MINUTE)).toBeNull();
	});

	it('peeks at the name without using the link up', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const token = createDeviceLink(db, ana.id, { ttlMs: 15 * MINUTE }, NOW);

		expect(peekDeviceLink(db, token, NOW)).toBe('Ana');
		expect(peekDeviceLink(db, token, NOW)).toBe('Ana');
		expect(redeemDeviceLink(db, token, NOW)?.id).toBe(ana.id);
	});

	it('peeks at who the link is for, with nothing but their id and name', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana', phone: '+15550100' }, NOW);
		const token = createDeviceLink(db, ana.id, { ttlMs: 15 * MINUTE }, NOW);

		expect(peekDeviceLinkUser(db, token, NOW)).toEqual({ id: ana.id, displayName: 'Ana' });
		expect(peekDeviceLinkUser(db, 'made-up', NOW)).toBeNull();
		expect(peekDeviceLinkUser(db, token, NOW + 15 * MINUTE)).toBeNull();
		redeemDeviceLink(db, token, NOW);
		expect(peekDeviceLinkUser(db, token, NOW)).toBeNull();
	});

	it('stops working at its expiry time', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const token = createDeviceLink(db, ana.id, { ttlMs: 15 * MINUTE }, NOW);
		const expiry = NOW + 15 * MINUTE;

		expect(peekDeviceLink(db, token, expiry - 1)).toBe('Ana');
		expect(peekDeviceLink(db, token, expiry)).toBeNull();
		expect(redeemDeviceLink(db, token, expiry)).toBeNull();
		expect(redeemDeviceLink(db, token, expiry - 1)?.id).toBe(ana.id);
	});

	it('knows nothing about a made-up token', () => {
		const db = createTestDb();
		expect(peekDeviceLink(db, 'made-up', NOW)).toBeNull();
		expect(redeemDeviceLink(db, 'made-up', NOW)).toBeNull();
	});

	it('stores only the hash of a 256-bit token', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const token = createDeviceLink(db, ana.id, { ttlMs: MINUTE }, NOW);
		const [row] = db.select().from(deviceLinks).all();

		expect(Buffer.from(token, 'base64url')).toHaveLength(32);
		expect(row.tokenHash).toBe(hashToken(token));
		expect(JSON.stringify(row)).not.toContain(token);
		expect(row).toMatchObject({ createdAt: NOW, expiresAt: NOW + MINUTE, usedAt: null });
	});

	it('makes a short code of 8 unambiguous characters', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		for (let i = 0; i < 50; i++) {
			const code = createDeviceLink(db, ana.id, { ttlMs: 10 * MINUTE, short: true }, NOW);
			expect(code).toHaveLength(8);
			expect([...code].every((char) => SHORT_CODE_ALPHABET.includes(char))).toBe(true);
		}
		expect(SHORT_CODE_ALPHABET).not.toMatch(/[01OIL]/);
	});

	it('redeems a short code typed in lower case with spaces around it', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const code = createDeviceLink(db, ana.id, { ttlMs: 10 * MINUTE, short: true }, NOW);
		const typed = ` ${code.toLowerCase()} `;

		expect(peekDeviceLink(db, typed, NOW)).toBe('Ana');
		expect(redeemDeviceLink(db, typed, NOW)?.id).toBe(ana.id);
		expect(redeemDeviceLink(db, code, NOW)).toBeNull();
	});

	it('does not accept a link token in the wrong case', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const token = createDeviceLink(db, ana.id, { ttlMs: MINUTE }, NOW);
		const swapped = token.toUpperCase() === token ? token.toLowerCase() : token.toUpperCase();
		expect(redeemDeviceLink(db, swapped, NOW)).toBeNull();
	});

	it('is dead once the session that made it is revoked, even if the row is still there', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const phone = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		const laptop = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		const fromPhone = createDeviceLink(
			db,
			ana.id,
			{ ttlMs: 60 * MINUTE, sessionId: phone.id },
			NOW
		);
		const fromLaptop = createDeviceLink(
			db,
			ana.id,
			{ ttlMs: 60 * MINUTE, sessionId: laptop.id },
			NOW
		);
		const fromSettings = createDeviceLink(db, ana.id, { ttlMs: 60 * MINUTE }, NOW);
		expect(peekDeviceLink(db, fromPhone, NOW)).toBe('Ana');

		// Revoked behind `revokeSession`'s back, so the link's row is not deleted.
		db.update(sessions).set({ revokedAt: NOW }).where(eq(sessions.id, phone.id)).run();

		expect(db.select().from(deviceLinks).all()).toHaveLength(3);
		expect(peekDeviceLinkUser(db, fromPhone, NOW)).toBeNull();
		expect(redeemDeviceLink(db, fromPhone, NOW)).toBeNull();
		expect(peekDeviceLink(db, fromLaptop, NOW)).toBe('Ana');
		expect(redeemDeviceLink(db, fromSettings, NOW)?.id).toBe(ana.id);
	});
});

describe('deleteUnusedDeviceLinks', () => {
	it('deletes every unused link and code of that person, whoever made it, and nothing else', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const session = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		const unused = [
			createDeviceLink(db, ana.id, { ttlMs: 15 * MINUTE }, NOW),
			createDeviceLink(db, ana.id, { ttlMs: 10 * MINUTE, short: true }, NOW),
			createDeviceLink(db, ana.id, { ttlMs: 60 * MINUTE, sessionId: session.id }, NOW),
			// Expired already, never used.
			createDeviceLink(db, ana.id, { ttlMs: 1 }, NOW - MINUTE)
		];
		const used = createDeviceLink(db, ana.id, { ttlMs: 15 * MINUTE }, NOW);
		redeemDeviceLink(db, used, NOW);
		const bobs = createDeviceLink(db, bob.id, { ttlMs: 15 * MINUTE }, NOW);

		expect(deleteUnusedDeviceLinks(db, ana.id)).toBe(unused.length);
		expect(deleteUnusedDeviceLinks(db, ana.id)).toBe(0);

		for (const link of unused) expect(redeemDeviceLink(db, link, NOW)).toBeNull();
		const left = db.select().from(deviceLinks).all();
		expect(left.map((row) => row.tokenHash).sort()).toEqual(
			[hashToken(used), hashToken(bobs)].sort()
		);
		expect(redeemDeviceLink(db, bobs, NOW)?.id).toBe(bob.id);
	});
});
