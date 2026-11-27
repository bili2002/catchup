import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	FLOOD,
	hashAtCost,
	longestNormalised,
	scryptCalls
} from '#lib/server/accounts/fixtures.ts';
import { HASHES_AT_ONCE, HASHES_WAITING, withHashSlot } from '#lib/server/accounts/hash-gate.ts';
import { verifyInSlot } from '#lib/server/accounts/hash.ts';
import { USERNAME_MAX_TYPED } from '#lib/server/accounts/usernames.ts';
import {
	createPasswordReset,
	PASSWORD_RESET_TTL_MS,
	passwordResetUsedBy,
	peekPasswordReset,
	redeemPasswordReset
} from '#lib/server/accounts/resets.ts';
import { SIGN_IN_TRIES, verifySignIn } from '#lib/server/accounts/verify-sign-in.ts';
import { createDeviceLink, redeemDeviceLink } from '#lib/server/auth/device-links.ts';
import { createSession, getUserBySessionToken } from '#lib/server/auth/sessions.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import {
	deviceLinks,
	passwordResets,
	passwords,
	pushSubscriptions,
	users
} from '#lib/server/db/schema.ts';
import { hashToken, newId, newToken } from '#lib/server/ids.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

// The rules, not the cost: the cheapest hash the format allows. `hash.spec.ts` runs the real one.
vi.mock('#lib/server/accounts/scrypt-params.ts', () => ({ SCRYPT: { N: 2 ** 14, r: 8, p: 1 } }));

vi.mock('node:crypto', async (original) => {
	const { countingCrypto } = await import('#lib/server/accounts/fixtures.ts');
	return countingCrypto(await original<typeof import('node:crypto')>());
});
vi.setConfig({ testTimeout: 30_000 });

const NOW = Date.UTC(2026, 10, 27, 12, 0);
const MINUTE = 60 * 1000;
const OLD = 'tomato soup 42';
const NEW = 'pumpkin soup 43';
const INVALID = {
	ok: false,
	error: {
		code: 'reset_invalid',
		message:
			"This link can't be used any more. Ask the friend who invited you to get you a new one."
	}
};

beforeEach(() => {
	resetRateLimits();
	scryptCalls.reset();
});

/** The owner, a person with a username and the password `OLD`, and one who has neither. */
async function people(db: Db) {
	const owner = insertUser(db, { displayName: 'Mira', username: 'mira', isAdmin: true }, NOW);
	const ana = insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
	const hash = await hashAtCost(OLD, { N: 2 ** 14, r: 8, p: 1 });
	db.insert(passwords).values({ userId: ana.id, hash, updatedAt: NOW }).run();
	const bob = insertUser(db, { displayName: 'Bob' }, NOW);
	scryptCalls.count = 0;
	return { owner, ana, bob };
}

function linkFor(db: Db, adminId: string, userId: string, now = NOW): string {
	const made = createPasswordReset(db, adminId, userId, now);
	if (!made.ok) throw new Error(made.error.message);
	return made.value.token;
}

const person = (db: Db, id: string) => db.select().from(users).where(eq(users.id, id)).get()!;
const passwordIs = async (db: Db, id: string, password: string) => {
	const row = db.select().from(passwords).where(eq(passwords.userId, id)).get();
	return (await verifyInSlot(row?.hash ?? null, password)).matches;
};
const code = async (pending: ReturnType<typeof redeemPasswordReset>) => {
	const result = await pending;
	return result.ok ? 'ok' : result.error.code;
};

describe('createPasswordReset', () => {
	it('gives the owner a one-time token for anybody, good for 24 hours, and stores only its hash', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);

		const made = createPasswordReset(db, owner.id, ana.id, NOW);

		expect(made).toEqual({
			ok: true,
			value: { token: expect.any(String) as string, expiresAt: NOW + PASSWORD_RESET_TTL_MS }
		});
		if (!made.ok) return;
		expect(PASSWORD_RESET_TTL_MS).toBe(24 * 60 * MINUTE);
		expect(Buffer.from(made.value.token, 'base64url')).toHaveLength(32);
		const rows = db.select().from(passwordResets).all();
		expect(rows).toEqual([
			{
				id: expect.any(String) as string,
				userId: ana.id,
				tokenHash: hashToken(made.value.token),
				createdBy: owner.id,
				createdAt: NOW,
				expiresAt: NOW + PASSWORD_RESET_TTL_MS,
				usedAt: null
			}
		]);
		expect(JSON.stringify(rows)).not.toContain(made.value.token);
	});

	it('is for the owner only, as the database says, whoever asks', async () => {
		const db = createTestDb();
		const { owner, ana, bob } = await people(db);

		expect(createPasswordReset(db, ana.id, bob.id, NOW)).toEqual({
			ok: false,
			error: { code: 'not_admin', message: 'Not found' }
		});
		// Not even for themselves: forgetting a password is not fixed by being signed in.
		expect(createPasswordReset(db, ana.id, ana.id, NOW)).toMatchObject({
			ok: false,
			error: { code: 'not_admin' }
		});
		expect(createPasswordReset(db, 'nobody', ana.id, NOW)).toMatchObject({
			ok: false,
			error: { code: 'not_admin' }
		});
		// The row is read each time: somebody who was the owner a moment ago is not asked twice.
		db.update(users).set({ isAdmin: false }).where(eq(users.id, owner.id)).run();
		expect(createPasswordReset(db, owner.id, ana.id, NOW)).toMatchObject({
			ok: false,
			error: { code: 'not_admin' }
		});
		expect(db.select().from(passwordResets).all()).toEqual([]);
	});

	it('says so when the person is not there, and lets the owner make one for themselves', async () => {
		const db = createTestDb();
		const { owner } = await people(db);

		expect(createPasswordReset(db, owner.id, 'nobody', NOW)).toMatchObject({
			ok: false,
			error: { code: 'user_not_found' }
		});
		expect(createPasswordReset(db, owner.id, owner.id, NOW).ok).toBe(true);
	});

	it('replaces the unused links made for that person before, and nobody else’s', async () => {
		const db = createTestDb();
		const { owner, ana, bob } = await people(db);
		const used = linkFor(db, owner.id, ana.id);
		expect(await code(redeemPasswordReset(db, used, { password: NEW }, NOW))).toBe('ok');
		const first = linkFor(db, owner.id, ana.id);
		const bobs = linkFor(db, owner.id, bob.id);

		const second = linkFor(db, owner.id, ana.id, NOW + MINUTE);

		expect(peekPasswordReset(db, first, NOW + MINUTE)).toBeNull();
		expect(peekPasswordReset(db, second, NOW + MINUTE)?.userId).toBe(ana.id);
		expect(peekPasswordReset(db, bobs, NOW + MINUTE)?.userId).toBe(bob.id);
		// The used one stays as a record until cleanup.
		expect(passwordResetUsedBy(db, used)).toBe(ana.id);
		expect(db.select().from(passwordResets).all()).toHaveLength(3);
	});
});

describe('peekPasswordReset', () => {
	it('says whose password a link would reset, and whether they must choose a username too', async () => {
		const db = createTestDb();
		const { owner, ana, bob } = await people(db);

		expect(peekPasswordReset(db, linkFor(db, owner.id, ana.id), NOW)).toEqual({
			userId: ana.id,
			displayName: 'Ana',
			username: 'ana.m',
			needsUsername: false
		});
		expect(peekPasswordReset(db, linkFor(db, owner.id, bob.id), NOW)).toEqual({
			userId: bob.id,
			displayName: 'Bob',
			username: null,
			needsUsername: true
		});
	});

	it('changes nothing: a link looked at many times still works', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const token = linkFor(db, owner.id, ana.id);
		const before = db.select().from(passwordResets).all();

		for (let i = 0; i < 3; i++) peekPasswordReset(db, token, NOW + i);

		expect(db.select().from(passwordResets).all()).toEqual(before);
		expect(await code(redeemPasswordReset(db, token, { password: NEW }, NOW + 5))).toBe('ok');
	});

	it('is null for a link that is unknown, malformed, expired or used', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const token = linkFor(db, owner.id, ana.id);

		expect(peekPasswordReset(db, newToken(), NOW)).toBeNull();
		expect(peekPasswordReset(db, '', NOW)).toBeNull();
		expect(peekPasswordReset(db, `${token}x`, NOW)).toBeNull();
		expect(peekPasswordReset(db, hashToken(token), NOW)).toBeNull();
		expect(peekPasswordReset(db, token, NOW + PASSWORD_RESET_TTL_MS - 1)).not.toBeNull();
		expect(peekPasswordReset(db, token, NOW + PASSWORD_RESET_TTL_MS)).toBeNull();
		expect(await code(redeemPasswordReset(db, token, { password: NEW }, NOW))).toBe('ok');
		expect(peekPasswordReset(db, token, NOW + 1)).toBeNull();
	});
});

describe('passwordResetUsedBy', () => {
	it('names the person only once the link has been used', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const token = linkFor(db, owner.id, ana.id);

		expect(passwordResetUsedBy(db, token)).toBeNull();
		expect(passwordResetUsedBy(db, newToken())).toBeNull();
		expect(passwordResetUsedBy(db, 'not a token')).toBeNull();

		expect(await code(redeemPasswordReset(db, token, { password: NEW }, NOW))).toBe('ok');

		expect(passwordResetUsedBy(db, token)).toBe(ana.id);
	});
});

describe('redeemPasswordReset', () => {
	it('sets the new password with one hash and returns the person, never the password or hash', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const token = linkFor(db, owner.id, ana.id);

		const redeemed = await redeemPasswordReset(db, token, { password: NEW }, NOW + MINUTE);

		expect(redeemed).toEqual({ ok: true, value: person(db, ana.id) });
		expect(scryptCalls.count).toBe(1);
		expect(await passwordIs(db, ana.id, NEW)).toBe(true);
		expect(await passwordIs(db, ana.id, OLD)).toBe(false);
		expect(db.select().from(passwordResets).get()?.usedAt).toBe(NOW + MINUTE);
		const returned = JSON.stringify(redeemed);
		for (const secret of [NEW, token, 'scrypt']) expect(returned).not.toContain(secret);
	});

	it('signs the person out everywhere and deletes all their unused sign-in links', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const sessions = [createSession(db, ana.id, NOW), createSession(db, ana.id, NOW)];
		const owners = createSession(db, owner.id, NOW);
		const sessionId = getUserBySessionToken(db, sessions[0])!.session.id;
		db.insert(pushSubscriptions)
			.values({
				id: newId(),
				userId: ana.id,
				sessionId,
				endpoint: 'https://push.example/1',
				p256dh: 'key',
				auth: 'auth',
				createdAt: NOW
			})
			.run();
		const links = [
			createDeviceLink(db, ana.id, { ttlMs: 15 * MINUTE }, NOW),
			createDeviceLink(db, ana.id, { ttlMs: 10 * MINUTE, short: true }, NOW),
			createDeviceLink(db, ana.id, { ttlMs: MINUTE, sessionId }, NOW)
		];
		const ownersLink = createDeviceLink(db, owner.id, { ttlMs: 15 * MINUTE }, NOW);
		const token = linkFor(db, owner.id, ana.id);

		expect(await code(redeemPasswordReset(db, token, { password: NEW }, NOW + 1))).toBe('ok');

		// Whoever knew the old password, or held a device of theirs, keeps nothing.
		expect(sessions.map((session) => getUserBySessionToken(db, session))).toEqual([null, null]);
		expect(db.select().from(pushSubscriptions).all()).toEqual([]);
		for (const link of links) expect(redeemDeviceLink(db, link, NOW + 2)).toBeNull();
		expect(db.select().from(deviceLinks).where(eq(deviceLinks.userId, ana.id)).all()).toEqual([]);
		// The owner, who made the link, is untouched.
		expect(getUserBySessionToken(db, owners)?.user.id).toBe(owner.id);
		expect(redeemDeviceLink(db, ownersLink, NOW + 2)?.id).toBe(owner.id);
	});

	it('works once', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const token = linkFor(db, owner.id, ana.id);
		expect(await code(redeemPasswordReset(db, token, { password: NEW }, NOW))).toBe('ok');
		const session = createSession(db, ana.id, NOW + 1);
		scryptCalls.count = 0;

		const again = await redeemPasswordReset(db, token, { password: 'a third password' }, NOW + 2);

		expect(again).toEqual(INVALID);
		expect(scryptCalls.count).toBe(0);
		expect(await passwordIs(db, ana.id, NEW)).toBe(true);
		expect(getUserBySessionToken(db, session)?.user.id).toBe(ana.id);
	});

	it('lets only one of two requests racing on the same link win', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const token = linkFor(db, owner.id, ana.id);
		const typed = ['the first password', 'the second password'];

		// Both see an unused link and both hash; the conditional UPDATE lets one through.
		const results = await Promise.all(
			typed.map((password) => redeemPasswordReset(db, token, { password }, NOW))
		);

		expect(results.map((result) => (result.ok ? 'ok' : result.error.code)).sort()).toEqual([
			'ok',
			'reset_invalid'
		]);
		const [won, lost] = results[0].ok ? typed : [typed[1], typed[0]];
		expect(await passwordIs(db, ana.id, won)).toBe(true);
		expect(await passwordIs(db, ana.id, lost)).toBe(false);
	});

	it('refuses, without a hash and with one answer, a link that is unknown, malformed, expired or replaced', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const expired = linkFor(db, owner.id, ana.id);
		const afterExpiry = NOW + PASSWORD_RESET_TTL_MS;

		expect(await redeemPasswordReset(db, newToken(), { password: NEW }, NOW)).toEqual(INVALID);
		expect(await redeemPasswordReset(db, 'not a token', { password: NEW }, NOW)).toEqual(INVALID);
		expect(await redeemPasswordReset(db, expired, { password: NEW }, afterExpiry)).toEqual(INVALID);
		const replaced = linkFor(db, owner.id, ana.id, afterExpiry);
		linkFor(db, owner.id, ana.id, afterExpiry);
		expect(await redeemPasswordReset(db, replaced, { password: NEW }, afterExpiry)).toEqual(
			INVALID
		);

		expect(scryptCalls.count).toBe(0);
		expect(await passwordIs(db, ana.id, OLD)).toBe(true);
	});

	it('refuses a link that expired while the password was being hashed', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const token = linkFor(db, owner.id, ana.id);

		const pending = redeemPasswordReset(db, token, { password: NEW }, NOW);
		// As if the owner had made a newer link in that moment.
		db.delete(passwordResets).run();

		expect(await pending).toEqual(INVALID);
		expect(await passwordIs(db, ana.id, OLD)).toBe(true);
	});

	it('refuses a password that breaks the rules and leaves the link usable', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const session = createSession(db, ana.id, NOW);
		const token = linkFor(db, owner.id, ana.id);
		const attempt = (password: string) => code(redeemPasswordReset(db, token, { password }, NOW));

		expect(await attempt('short')).toBe('password_too_short');
		expect(await attempt('x'.repeat(201))).toBe('password_too_long');
		expect(await attempt('ANA.M')).toBe('password_too_short');
		expect(await attempt('ana.m'.repeat(2))).toBe('ok');
		expect(scryptCalls.count).toBe(1);
		expect(getUserBySessionToken(db, session)).toBeNull();
	});

	it('refuses the person’s own name or username as the password', async () => {
		const db = createTestDb();
		const owner = insertUser(db, { displayName: 'Mira', username: 'mira', isAdmin: true }, NOW);
		const niko = insertUser(db, { displayName: 'Niko Nikolov', username: 'niko.nikolov' }, NOW);
		const token = linkFor(db, owner.id, niko.id);

		expect(await code(redeemPasswordReset(db, token, { password: 'NIKO NIKOLOV' }, NOW))).toBe(
			'password_is_name'
		);
		expect(await code(redeemPasswordReset(db, token, { password: 'Niko.Nikolov' }, NOW))).toBe(
			'password_is_name'
		);
		expect(scryptCalls.count).toBe(0);
		expect(peekPasswordReset(db, token, NOW)?.userId).toBe(niko.id);
	});

	it('never changes a username: one sent for a person who has one is ignored', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const token = linkFor(db, owner.id, ana.id);

		const redeemed = await redeemPasswordReset(
			db,
			token,
			{ password: NEW, username: 'a.new.name' },
			NOW
		);

		expect(redeemed).toMatchObject({ ok: true, value: { username: 'ana.m' } });
		expect(person(db, ana.id).username).toBe('ana.m');
	});

	it('ignores even a username that could not be chosen, or that somebody else has', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);

		// For a person who has a username it is not looked at at all, so it cannot be refused.
		for (const username of ['x', 'not a username', 'support', 'mira', FLOOD]) {
			const token = linkFor(db, owner.id, ana.id);
			const redeemed = await redeemPasswordReset(db, token, { password: NEW, username }, NOW);
			expect(redeemed, username.slice(0, 20)).toMatchObject({
				ok: true,
				value: { username: 'ana.m' }
			});
		}
		expect(person(db, owner.id).username).toBe('mira');
	});

	it('refuses over-long text by its length as typed, without normalising or hashing it, and keeps the link', async () => {
		const db = createTestDb();
		const { owner, ana, bob } = await people(db);
		const forAna = linkFor(db, owner.id, ana.id);
		const forBob = linkFor(db, owner.id, bob.id);
		const codes: string[] = [];

		const longest = await longestNormalised(async () => {
			codes.push(await code(redeemPasswordReset(db, forAna, { password: FLOOD }, NOW)));
			codes.push(
				await code(redeemPasswordReset(db, forBob, { password: FLOOD, username: 'bob.b' }, NOW))
			);
			codes.push(
				await code(redeemPasswordReset(db, forBob, { password: NEW, username: FLOOD }, NOW))
			);
		});

		expect(codes).toEqual(['password_too_long', 'password_too_long', 'username_length']);
		expect(scryptCalls.count).toBe(0);
		expect(longest).toBeLessThanOrEqual(USERNAME_MAX_TYPED);
		expect(peekPasswordReset(db, forAna, NOW)?.userId).toBe(ana.id);
		expect(peekPasswordReset(db, forBob, NOW)?.userId).toBe(bob.id);
	});

	it('passes on a database failure that is not a taken username, instead of calling it "taken"', async () => {
		const db = createTestDb();
		const { owner, bob } = await people(db);
		const token = linkFor(db, owner.id, bob.id);
		db.run(sql`DROP TABLE passwords`);

		const failure = await redeemPasswordReset(
			db,
			token,
			{ password: 'a very secret password', username: 'a.free.username' },
			NOW
		).then(
			(result) => result,
			(error: Error) => error
		);

		expect(failure).toBeInstanceOf(Error);
		expect(failure).toMatchObject({ code: 'SQLITE_ERROR' });
		const said = `${(failure as Error).message}\n${(failure as Error).stack}`;
		expect(said).not.toContain('a very secret password');
		expect(said).not.toContain('a.free.username');
		expect(said).not.toContain(token);
		// The whole transaction went: the link is unused and the person has no username.
		expect(peekPasswordReset(db, token, NOW)?.userId).toBe(bob.id);
		expect(person(db, bob.id).username).toBeNull();
	});

	describe('for a person who has no username yet', () => {
		it('asks for one, checks it like any new username, and keeps the link usable until it is right', async () => {
			const db = createTestDb();
			const { owner, bob } = await people(db);
			const session = createSession(db, bob.id, NOW);
			const token = linkFor(db, owner.id, bob.id);
			const attempt = (username?: string) =>
				code(redeemPasswordReset(db, token, { password: NEW, username }, NOW));

			expect(await attempt()).toBe('username_empty');
			expect(await attempt('')).toBe('username_empty');
			expect(await attempt('bo')).toBe('username_length');
			expect(await attempt('bob b')).toBe('username_characters');
			expect(await attempt('b\u043eb')).toBe('username_mixed_scripts');
			expect(await attempt('support')).toBe('username_taken');
			// Somebody has it already, however it is typed.
			expect(await attempt('ANA.M')).toBe('username_taken');
			expect(scryptCalls.count).toBe(0);
			expect(person(db, bob.id).username).toBeNull();
			expect(getUserBySessionToken(db, session)?.user.id).toBe(bob.id);

			const redeemed = await redeemPasswordReset(
				db,
				token,
				{ password: NEW, username: ' Bob.B ' },
				NOW
			);

			expect(redeemed).toMatchObject({ ok: true, value: { id: bob.id, username: 'bob.b' } });
			expect(await passwordIs(db, bob.id, NEW)).toBe(true);
			expect(getUserBySessionToken(db, session)).toBeNull();
			// And they can sign in with the pair.
			const signedIn = await verifySignIn(
				db,
				{ username: 'bob.b', password: NEW },
				'192.0.2.1',
				NOW
			);
			expect(signedIn).toMatchObject({ ok: true, value: { id: bob.id } });
		});

		it('refuses a password that is the username being chosen', async () => {
			const db = createTestDb();
			const { owner, bob } = await people(db);
			const token = linkFor(db, owner.id, bob.id);

			expect(
				await code(
					redeemPasswordReset(db, token, { password: 'Bob.Builder', username: 'bob.builder' }, NOW)
				)
			).toBe('password_is_name');
		});

		it('leaves the link unused, and the person as they were, when the username is taken during the hash', async () => {
			const db = createTestDb();
			const { owner, ana, bob } = await people(db);
			const niko = insertUser(db, { displayName: 'Niko' }, NOW);
			const session = createSession(db, bob.id, NOW);
			const token = linkFor(db, owner.id, bob.id);

			const pending = redeemPasswordReset(db, token, { password: NEW, username: 'sunny' }, NOW);
			// Lands while `pending` is hashing: the look before the hash saw nobody with it.
			db.update(users).set({ username: 'sunny' }).where(eq(users.id, niko.id)).run();

			expect(await pending).toEqual({
				ok: false,
				error: { code: 'username_taken', message: 'That one is taken. Pick another' }
			});
			// The whole transaction went, the link's use included.
			expect(peekPasswordReset(db, token, NOW)?.userId).toBe(bob.id);
			expect(person(db, bob.id).username).toBeNull();
			expect(
				db
					.select()
					.from(passwords)
					.all()
					.map((row) => row.userId)
			).toEqual([ana.id]);
			expect(getUserBySessionToken(db, session)?.user.id).toBe(bob.id);

			expect(
				await code(redeemPasswordReset(db, token, { password: NEW, username: 'sunny.b' }, NOW))
			).toBe('ok');
		});

		it('keeps the username they chose themselves while the link was being used', async () => {
			const db = createTestDb();
			const { owner, bob } = await people(db);
			const token = linkFor(db, owner.id, bob.id);

			const pending = redeemPasswordReset(
				db,
				token,
				{ password: NEW, username: 'typed.here' },
				NOW
			);
			db.update(users).set({ username: 'chosen.first' }).where(eq(users.id, bob.id)).run();

			expect(await pending).toMatchObject({ ok: true, value: { username: 'chosen.first' } });
			expect(await passwordIs(db, bob.id, NEW)).toBe(true);
		});
	});

	it('is refused, with the link left unused, while the server is hashing as much as it will', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const token = linkFor(db, owner.id, ana.id);
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const occupying = Array.from({ length: HASHES_AT_ONCE + HASHES_WAITING }, () =>
			withHashSlot(() => held)
		);

		expect(await redeemPasswordReset(db, token, { password: NEW }, NOW)).toEqual({
			ok: false,
			error: { code: 'refused', message: 'Catchup is busy right now. Try again in a moment.' }
		});
		release();
		await Promise.all(occupying);

		expect(await passwordIs(db, ana.id, OLD)).toBe(true);
		expect(await code(redeemPasswordReset(db, token, { password: NEW }, NOW))).toBe('ok');
	});

	it('is behind neither sign-in limit: it is the way out of a username somebody keeps locked', async () => {
		const db = createTestDb();
		const { owner, ana } = await people(db);
		const from = '203.0.113.20';
		for (let i = 0; i < SIGN_IN_TRIES; i++) {
			await verifySignIn(db, { username: 'ana.m', password: `guess ${i}` }, from, NOW);
		}
		expect(await verifySignIn(db, { username: 'ana.m', password: OLD }, from, NOW)).toMatchObject({
			ok: false,
			error: { code: 'refused' }
		});
		// Dead links count against nobody either.
		for (let i = 0; i < 30; i++) {
			expect(await code(redeemPasswordReset(db, newToken(), { password: NEW }, NOW))).toBe(
				'reset_invalid'
			);
		}

		const token = linkFor(db, owner.id, ana.id);
		expect(await code(redeemPasswordReset(db, token, { password: NEW }, NOW))).toBe('ok');
	});
});
