import { beforeEach, describe, expect, it } from 'vitest';
import { createDeviceLink, peekDeviceLink } from '#lib/server/auth/device-links.ts';
import {
	createSignInCode,
	normalizeSignInCode,
	redeemSignInCode,
	SIGN_IN_CODE_TRIES,
	SIGN_IN_CODE_TTL_MS,
	SIGN_IN_CODE_WINDOW_MS
} from '#lib/server/auth/sign-in-code.ts';
import { createSession, getUserBySessionToken } from '#lib/server/auth/sessions.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { deviceLinks } from '#lib/server/db/schema.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const HOME = '203.0.113.7';
const ELSEWHERE = '203.0.113.8';
/** Shaped like a code, and never the one a test made (asserted where it matters). */
const WRONG = 'ZZZZ9999';

beforeEach(() => resetRateLimits());

describe('createSignInCode', () => {
	it('makes an 8-character code good for 10 minutes that belongs to no session', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const { code, expiresAt } = createSignInCode(db, ana.id, NOW);

		expect(code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
		expect(expiresAt).toBe(NOW + SIGN_IN_CODE_TTL_MS);
		expect(db.select().from(deviceLinks).all()).toMatchObject([
			{ userId: ana.id, sessionId: null, expiresAt, usedAt: null }
		]);
	});
});

describe('a new code replaces the ones before it', () => {
	it('stops an earlier unused code working the moment a new one is made', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const first = createSignInCode(db, ana.id, NOW);
		const second = createSignInCode(db, ana.id, NOW + 1000);

		expect(peekDeviceLink(db, first.code, NOW + 2000)).toBeNull();
		expect(redeemSignInCode(db, first.code, HOME, NOW + 2000)).toMatchObject({
			ok: false,
			error: { code: 'wrong' }
		});
		expect(redeemSignInCode(db, second.code, HOME, NOW + 2000)).toMatchObject({
			ok: true,
			value: { id: ana.id }
		});
	});

	it("leaves alone other people's codes, sign-in links, manifest codes and used codes", () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const session = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		const bobs = createSignInCode(db, bob.id, NOW);
		const fromSettings = createDeviceLink(db, ana.id, { ttlMs: 15 * 60 * 1000 }, NOW);
		const manifest = createDeviceLink(
			db,
			ana.id,
			{ ttlMs: SIGN_IN_CODE_TTL_MS, sessionId: session.id },
			NOW
		);
		const used = createSignInCode(db, ana.id, NOW);
		redeemSignInCode(db, used.code, HOME, NOW);

		createSignInCode(db, ana.id, NOW + 1000);

		expect(peekDeviceLink(db, bobs.code, NOW + 2000)).toBe('Bob');
		expect(peekDeviceLink(db, fromSettings, NOW + 2000)).toBe('Ana');
		expect(peekDeviceLink(db, manifest, NOW + 2000)).toBe('Ana');
		// Bob's, the link, the manifest code, the used one (kept until cleanup) and the new one.
		expect(db.select().from(deviceLinks).all()).toHaveLength(5);
	});
});

describe('normalizeSignInCode', () => {
	it('accepts a code however it was typed', () => {
		expect(normalizeSignInCode('ABCD2345')).toBe('ABCD2345');
		expect(normalizeSignInCode('  abcd 2345\n')).toBe('ABCD2345');
		expect(normalizeSignInCode('abcd-2345')).toBe('ABCD2345');
	});

	it('refuses anything that could not be a code', () => {
		for (const typed of ['', 'ABCD234', 'ABCD23456', 'ABCD234O', 'ABCD2341', 'ABCD234!']) {
			expect(normalizeSignInCode(typed)).toBeNull();
		}
	});
});

describe('redeemSignInCode', () => {
	it('signs in the person the code is for, once', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		insertUser(db, { displayName: 'Bob' }, NOW);
		const { code } = createSignInCode(db, ana.id, NOW);
		const typed = `${code.slice(0, 4).toLowerCase()} ${code.slice(4).toLowerCase()}`;

		expect(redeemSignInCode(db, typed, HOME, NOW + 1)).toEqual({ ok: true, value: ana });
		expect(redeemSignInCode(db, code, HOME, NOW + 2)).toMatchObject({
			ok: false,
			error: { code: 'wrong' }
		});
	});

	it('does not accept a code after 10 minutes', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const { code } = createSignInCode(db, ana.id, NOW);

		const late = redeemSignInCode(db, code, HOME, NOW + SIGN_IN_CODE_TTL_MS);

		expect(late).toMatchObject({ ok: false, error: { code: 'wrong' } });
		expect(late.ok || late.error.message).toContain('more than 10 minutes ago');
	});

	it('refuses every try from an address after 5 wrong ones, the right code included', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const { code } = createSignInCode(db, ana.id, NOW);
		expect(code).not.toBe(WRONG);

		for (let i = 0; i < SIGN_IN_CODE_TRIES; i++) {
			expect(redeemSignInCode(db, WRONG, HOME, NOW + i)).toMatchObject({
				ok: false,
				error: { code: 'wrong' }
			});
		}

		expect(redeemSignInCode(db, WRONG, HOME, NOW + 10)).toMatchObject({
			ok: false,
			error: { code: 'refused' }
		});
		const right = redeemSignInCode(db, code, HOME, NOW + 11);
		expect(right).toMatchObject({ ok: false, error: { code: 'refused' } });
		expect(right.ok || right.error.message).toContain('Wait 10 minutes');
		// Refused without being looked at: the code is still unused.
		expect(peekDeviceLink(db, code, NOW + 11)).toBe('Ana');
		// Somebody on another connection is not held up by it.
		expect(redeemSignInCode(db, code, ELSEWHERE, NOW + 12)).toMatchObject({ ok: true });
	});

	it('lets the address try again once 10 minutes have passed since its first wrong try', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		for (let i = 0; i < SIGN_IN_CODE_TRIES; i++) redeemSignInCode(db, WRONG, HOME, NOW);
		const { code } = createSignInCode(db, ana.id, NOW + SIGN_IN_CODE_WINDOW_MS - 1);

		expect(redeemSignInCode(db, code, HOME, NOW + SIGN_IN_CODE_WINDOW_MS - 1)).toMatchObject({
			ok: false,
			error: { code: 'refused' }
		});
		expect(redeemSignInCode(db, code, HOME, NOW + SIGN_IN_CODE_WINDOW_MS)).toMatchObject({
			ok: true,
			value: { id: ana.id }
		});
	});

	it('counts only wrong tries: right codes and mistyped shapes use nothing up', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		for (let i = 0; i < 2 * SIGN_IN_CODE_TRIES; i++) {
			const { code } = createSignInCode(db, ana.id, NOW);
			expect(redeemSignInCode(db, code, HOME, NOW)).toMatchObject({ ok: true });
			expect(redeemSignInCode(db, 'ABC', HOME, NOW)).toMatchObject({
				ok: false,
				error: { code: 'malformed' }
			});
		}
		for (let i = 0; i < SIGN_IN_CODE_TRIES - 1; i++) redeemSignInCode(db, WRONG, HOME, NOW);

		const { code } = createSignInCode(db, ana.id, NOW);
		expect(redeemSignInCode(db, code, HOME, NOW)).toMatchObject({ ok: true });
	});

	it('never signs in with a full-length link pasted into the field', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const link = createDeviceLink(db, ana.id, { ttlMs: SIGN_IN_CODE_TTL_MS }, NOW);

		expect(redeemSignInCode(db, link, HOME, NOW)).toMatchObject({
			ok: false,
			error: { code: 'malformed' }
		});
		expect(peekDeviceLink(db, link, NOW)).toBe('Ana');
	});
});
