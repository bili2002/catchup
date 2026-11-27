import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	createDeviceLink,
	peekDeviceLink,
	redeemDeviceLink
} from '#lib/server/auth/device-links.ts';
import {
	isLiveManifestCode,
	MANIFEST_CODE_KEEP_MS,
	MANIFEST_CODE_MAX_LIVE,
	MANIFEST_CODE_TTL_MS,
	manifestCodeFor
} from '#lib/server/auth/manifest-code.ts';
import { createSession, getUserBySessionToken, revokeSession } from '#lib/server/auth/sessions.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { deviceLinks, sessions } from '#lib/server/db/schema.ts';
import { hashToken } from '#lib/server/ids.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

function signedIn(db: Db, displayName = 'Ana') {
	const user = insertUser(db, { displayName }, NOW);
	const { session } = getUserBySessionToken(db, createSession(db, user.id, NOW))!;
	return { userId: user.id, sessionId: session.id };
}

function linksOf(db: Db, sessionId: string) {
	return db.select().from(deviceLinks).where(eq(deviceLinks.sessionId, sessionId)).all();
}

describe('manifestCodeFor', () => {
	it('makes a 7-day code on the first page view, tied to the session, storing only its hash', () => {
		const db = createTestDb();
		const ana = signedIn(db);

		const first = manifestCodeFor(db, { ...ana, held: undefined }, NOW);

		expect(first.minted).toBe(true);
		expect(first.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const rows = linksOf(db, ana.sessionId);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			userId: ana.userId,
			tokenHash: hashToken(first.code!),
			createdAt: NOW,
			expiresAt: NOW + MANIFEST_CODE_TTL_MS,
			usedAt: null
		});
		expect(JSON.stringify(rows)).not.toContain(first.code);
		expect(peekDeviceLink(db, first.code!, NOW)).toBe('Ana');
	});

	it('gives the held code again on every page view, writing nothing, while 3 days are left', () => {
		const db = createTestDb();
		const ana = signedIn(db);
		const { code } = manifestCodeFor(db, { ...ana, held: undefined }, NOW);

		for (const later of [1, MINUTE, DAY, MANIFEST_CODE_TTL_MS - MANIFEST_CODE_KEEP_MS]) {
			expect(manifestCodeFor(db, { ...ana, held: code! }, NOW + later)).toEqual({
				code,
				minted: false
			});
		}
		expect(linksOf(db, ana.sessionId)).toHaveLength(1);
	});

	it('replaces a code with less than 3 days left, and the old one works until its own end', () => {
		const db = createTestDb();
		const ana = signedIn(db);
		const { code: old } = manifestCodeFor(db, { ...ana, held: undefined }, NOW);
		const later = NOW + MANIFEST_CODE_TTL_MS - MANIFEST_CODE_KEEP_MS + 1;

		const next = manifestCodeFor(db, { ...ana, held: old! }, later);

		expect(next.minted).toBe(true);
		expect(next.code).not.toBe(old);
		expect(linksOf(db, ana.sessionId)).toHaveLength(2);
		// Added to the Home Screen from a page that still carried the old one: first launch works.
		expect(peekDeviceLink(db, old!, NOW + MANIFEST_CODE_TTL_MS - 1)).toBe('Ana');
		expect(peekDeviceLink(db, old!, NOW + MANIFEST_CODE_TTL_MS)).toBeNull();
		// And from then on it is the new one that is reused.
		expect(manifestCodeFor(db, { ...ana, held: next.code! }, later + DAY)).toEqual({
			code: next.code,
			minted: false
		});
	});

	it('makes a new one on the page view after the held code was used', () => {
		const db = createTestDb();
		const ana = signedIn(db);
		const { code } = manifestCodeFor(db, { ...ana, held: undefined }, NOW);
		expect(redeemDeviceLink(db, code!, NOW + MINUTE)?.id).toBe(ana.userId);

		const next = manifestCodeFor(db, { ...ana, held: code! }, NOW + 2 * MINUTE);

		expect(next.minted).toBe(true);
		expect(next.code).not.toBe(code);
		expect(peekDeviceLink(db, next.code!, NOW + 2 * MINUTE)).toBe('Ana');
	});

	it('makes a new one for a browser that lost the cookie, but never more than 3 unused ones', () => {
		const db = createTestDb();
		const ana = signedIn(db);

		const made = [0, 1, 2].map((i) => manifestCodeFor(db, { ...ana, held: undefined }, NOW + i));
		expect(made.map((result) => result.minted)).toEqual([true, true, true]);
		expect(new Set(made.map((result) => result.code)).size).toBe(MANIFEST_CODE_MAX_LIVE);

		expect(manifestCodeFor(db, { ...ana, held: undefined }, NOW + 3)).toEqual({
			code: null,
			minted: false
		});
		expect(manifestCodeFor(db, { ...ana, held: 'not-a-code' }, NOW + 3)).toEqual({
			code: null,
			minted: false
		});
		expect(linksOf(db, ana.sessionId)).toHaveLength(MANIFEST_CODE_MAX_LIVE);

		// At the limit, a held code that still works is better than none, even with under 3 days left.
		const late = NOW + MANIFEST_CODE_TTL_MS - DAY;
		expect(manifestCodeFor(db, { ...ana, held: made[2].code! }, late)).toEqual({
			code: made[2].code,
			minted: false
		});
		// Once they have run out there is room again.
		expect(manifestCodeFor(db, { ...ana, held: made[2].code! }, NOW + 8 * DAY).minted).toBe(true);
	});

	it("never gives out a code held in the cookie that is another session's, or not a manifest code", () => {
		const db = createTestDb();
		const ana = signedIn(db);
		const bob = signedIn(db, 'Bob');
		const bobs = manifestCodeFor(db, { ...bob, held: undefined }, NOW).code!;
		const fromSettings = createDeviceLink(db, ana.userId, { ttlMs: DAY }, NOW);
		const typed = createDeviceLink(db, ana.userId, { ttlMs: DAY, short: true }, NOW);

		for (const held of [bobs, fromSettings, typed]) {
			const result = manifestCodeFor(db, { ...ana, held }, NOW);
			expect(result.minted).toBe(true);
			expect(result.code).not.toBe(held);
			redeemDeviceLink(db, result.code!, NOW);
		}
	});

	it('is dead once its session is revoked, as on signing out', () => {
		const db = createTestDb();
		const ana = signedIn(db);
		const { code } = manifestCodeFor(db, { ...ana, held: undefined }, NOW);

		revokeSession(db, ana.sessionId, NOW + MINUTE);

		expect(peekDeviceLink(db, code!, NOW + MINUTE)).toBeNull();
		expect(redeemDeviceLink(db, code!, NOW + MINUTE)).toBeNull();
		expect(isLiveManifestCode(db, code!, NOW + MINUTE)).toBe(false);
	});
});

describe('a session that is no longer signed in', () => {
	it('is given no code: not a new one, and not the one it holds', () => {
		const db = createTestDb();
		const ana = signedIn(db);
		const { code } = manifestCodeFor(db, { ...ana, held: undefined }, NOW);

		// A request that passed the hook just before another one signed the session out.
		revokeSession(db, ana.sessionId, NOW + MINUTE);

		for (const held of [undefined, code!]) {
			expect(manifestCodeFor(db, { ...ana, held }, NOW + MINUTE)).toEqual({
				code: null,
				minted: false
			});
		}
		expect(linksOf(db, ana.sessionId)).toHaveLength(0);
		expect(
			manifestCodeFor(db, { ...ana, sessionId: 'no-such-session', held: undefined }, NOW)
		).toEqual({ code: null, minted: false });
		expect(db.select().from(deviceLinks).all()).toHaveLength(0);
	});

	it('has no live code even if a row of its survived the sign-out', () => {
		const db = createTestDb();
		const ana = signedIn(db);
		const { code } = manifestCodeFor(db, { ...ana, held: undefined }, NOW);

		// Revoked behind `revokeSession`'s back, so the code's row is not deleted.
		db.update(sessions).set({ revokedAt: NOW }).where(eq(sessions.id, ana.sessionId)).run();

		expect(linksOf(db, ana.sessionId)).toHaveLength(1);
		expect(isLiveManifestCode(db, code!, NOW)).toBe(false);
		expect(peekDeviceLink(db, code!, NOW)).toBeNull();
		expect(redeemDeviceLink(db, code!, NOW)).toBeNull();
	});
});

describe('isLiveManifestCode', () => {
	it('is true only for an unused, unexpired code made for a manifest address', () => {
		const db = createTestDb();
		const ana = signedIn(db);
		const { code } = manifestCodeFor(db, { ...ana, held: undefined }, NOW);

		expect(isLiveManifestCode(db, code!, NOW)).toBe(true);
		expect(isLiveManifestCode(db, code!, NOW + MANIFEST_CODE_TTL_MS - 1)).toBe(true);
		expect(isLiveManifestCode(db, code!, NOW + MANIFEST_CODE_TTL_MS)).toBe(false);
		expect(
			isLiveManifestCode(db, code!.slice(0, -1) + (code!.endsWith('A') ? 'B' : 'A'), NOW)
		).toBe(false);
		expect(isLiveManifestCode(db, '', NOW)).toBe(false);
		// Looking changed nothing.
		expect(peekDeviceLink(db, code!, NOW)).toBe('Ana');

		redeemDeviceLink(db, code!, NOW);
		expect(isLiveManifestCode(db, code!, NOW)).toBe(false);
	});

	it('says no to a typed sign-in code and to an "add another device" link, live as they are', () => {
		const db = createTestDb();
		const ana = signedIn(db);
		const typed = createDeviceLink(db, ana.userId, { ttlMs: DAY, short: true }, NOW);
		const fromSettings = createDeviceLink(db, ana.userId, { ttlMs: DAY }, NOW);

		expect(isLiveManifestCode(db, typed, NOW)).toBe(false);
		expect(isLiveManifestCode(db, typed.toLowerCase(), NOW)).toBe(false);
		expect(isLiveManifestCode(db, fromSettings, NOW)).toBe(false);
		expect(peekDeviceLink(db, typed, NOW)).toBe('Ana');
	});
});
