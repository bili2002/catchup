import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FLOOD, longestNormalised, scryptCalls } from '#lib/server/accounts/fixtures.ts';
import { HASHES_AT_ONCE, HASHES_WAITING, withHashSlot } from '#lib/server/accounts/hash-gate.ts';
import { verifySignIn } from '#lib/server/accounts/verify-sign-in.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { friendships, passwords, users } from '#lib/server/db/schema.ts';
import { areFriends } from '#lib/server/friends/index.ts';
import {
	BAD_INVITE_LIMIT,
	BAD_INVITE_WINDOW_MS,
	findUserByInviteToken,
	joinByInvite,
	lookUpInvite,
	rotateInviteToken
} from '#lib/server/friends/invites.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

// The rules, not the cost: the cheapest hash the format allows. `hash.spec.ts` runs the real one.
vi.mock('#lib/server/accounts/scrypt-params.ts', () => ({ SCRYPT: { N: 2 ** 14, r: 8, p: 1 } }));

vi.mock('node:crypto', async (original) => {
	const { countingCrypto } = await import('#lib/server/accounts/fixtures.ts');
	return countingCrypto(await original<typeof import('node:crypto')>());
});
vi.setConfig({ testTimeout: 30_000 });

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const SETUP = 'setup-token-for-tests';
const from = (clientAddress: string, setupToken: string | undefined = undefined) => ({
	clientAddress,
	setupToken
});

beforeEach(() => {
	resetRateLimits();
	scryptCalls.reset();
});

describe('findUserByInviteToken', () => {
	it("finds the person by their invite link's token and nobody by another", () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		insertUser(db, { displayName: 'Bob' }, NOW);

		expect(findUserByInviteToken(db, ana.inviteToken)?.id).toBe(ana.id);
		expect(findUserByInviteToken(db, 'no-such-token')).toBeNull();
		expect(findUserByInviteToken(db, '')).toBeNull();
	});
});

describe('rotateInviteToken', () => {
	it('gives a new token and stops the old one working', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);

		const fresh = rotateInviteToken(db, ana.id);

		expect(fresh).not.toBe(ana.inviteToken);
		expect(fresh).toHaveLength(43);
		expect(findUserByInviteToken(db, ana.inviteToken)).toBeNull();
		expect(findUserByInviteToken(db, fresh)?.id).toBe(ana.id);
		// Nobody else's link changes.
		expect(findUserByInviteToken(db, bob.inviteToken)?.id).toBe(bob.id);
	});

	it('throws for a person who does not exist', () => {
		const db = createTestDb();
		expect(() => rotateInviteToken(db, 'nobody')).toThrow(/unknown user/);
	});
});

describe('lookUpInvite', () => {
	it("recognises a person's invite link", () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const found = lookUpInvite(db, ana.inviteToken, from('a', SETUP), NOW);

		expect(found).toMatchObject({ kind: 'friend', inviter: { id: ana.id } });
	});

	it('accepts the setup token only while nobody has joined', () => {
		const db = createTestDb();

		expect(lookUpInvite(db, SETUP, from('a', SETUP), NOW)).toEqual({ kind: 'setup' });

		insertUser(db, { displayName: 'Ana' }, NOW);
		expect(lookUpInvite(db, SETUP, from('a', SETUP), NOW)).toEqual({ kind: 'unknown' });
	});

	it('treats the setup link as unknown when no setup token is configured or it is wrong', () => {
		const db = createTestDb();

		expect(lookUpInvite(db, SETUP, from('a'), NOW)).toEqual({ kind: 'unknown' });
		expect(lookUpInvite(db, '', from('a', ''), NOW)).toEqual({ kind: 'unknown' });
		expect(lookUpInvite(db, 'wrong', from('a', SETUP), NOW)).toEqual({ kind: 'unknown' });
		expect(lookUpInvite(db, SETUP + 'x', from('a', SETUP), NOW)).toEqual({ kind: 'unknown' });
	});

	it('refuses an address after ten bad tokens in ten minutes, and only that address', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		for (let i = 0; i < BAD_INVITE_LIMIT; i++) {
			expect(lookUpInvite(db, `bad-${i}`, from('a'), NOW + i)).toEqual({ kind: 'unknown' });
		}
		expect(lookUpInvite(db, 'bad-again', from('a'), NOW + 20)).toEqual({ kind: 'refused' });
		expect(lookUpInvite(db, 'bad-again', from('a'), NOW + 21)).toEqual({ kind: 'refused' });

		// Another address is unaffected, and a link that exists keeps working for the refused one.
		expect(lookUpInvite(db, 'bad', from('b'), NOW + 22)).toEqual({ kind: 'unknown' });
		expect(lookUpInvite(db, ana.inviteToken, from('a'), NOW + 23).kind).toBe('friend');

		// Ten minutes after the first bad token the count starts again.
		expect(lookUpInvite(db, 'bad', from('a'), NOW + BAD_INVITE_WINDOW_MS - 1)).toEqual({
			kind: 'refused'
		});
		expect(lookUpInvite(db, 'bad', from('a'), NOW + BAD_INVITE_WINDOW_MS)).toEqual({
			kind: 'unknown'
		});
	});

	it('does not count links that exist against the address', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		for (let i = 0; i < BAD_INVITE_LIMIT * 2; i++) {
			lookUpInvite(db, ana.inviteToken, from('a'), NOW);
		}

		expect(lookUpInvite(db, 'bad', from('a'), NOW)).toEqual({ kind: 'unknown' });
	});
});

describe('joinByInvite', () => {
	it('creates the person, with their zone, as a friend of the inviter', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);

		const joined = joinByInvite(db, ana.id, { displayName: '  Bob ', tz: 'Europe/Sofia' }, NOW);

		expect(joined.ok).toBe(true);
		if (!joined.ok) return;
		expect(joined.value).toMatchObject({ displayName: 'Bob', tz: 'Europe/Sofia' });
		expect(joined.value.inviteToken).not.toBe(ana.inviteToken);
		expect(areFriends(db, joined.value.id, ana.id)).toBe(true);
		expect(areFriends(db, joined.value.id, mira.id)).toBe(false);
	});

	it('refuses an empty or over-long name and writes nothing', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const empty = joinByInvite(db, ana.id, { displayName: '   ' }, NOW);
		const long = joinByInvite(db, ana.id, { displayName: 'x'.repeat(41) }, NOW);

		expect(empty).toMatchObject({ ok: false, error: { code: 'name_empty' } });
		expect(long).toMatchObject({ ok: false, error: { code: 'name_too_long' } });
		expect(db.select().from(users).all()).toHaveLength(1);
		expect(db.select().from(friendships).all()).toHaveLength(0);
	});

	it('leaves no person behind when the friendship cannot be made', () => {
		const db = createTestDb();

		expect(() => joinByInvite(db, 'no-such-inviter', { displayName: 'Bob' }, NOW)).toThrow();
		expect(db.select().from(users).all()).toHaveLength(0);
	});

	it('creates the first account with no inviter, and only the first', () => {
		const db = createTestDb();

		const first = joinByInvite(db, null, { displayName: 'Ana' }, NOW);
		const second = joinByInvite(db, null, { displayName: 'Bob' }, NOW);

		expect(first).toMatchObject({ ok: true, value: { displayName: 'Ana' } });
		expect(second).toMatchObject({ ok: false, error: { code: 'invite_invalid' } });
		expect(db.select().from(users).all()).toHaveLength(1);
		expect(db.select().from(friendships).all()).toHaveLength(0);
	});

	it('makes the first account the owner, and nobody who joins after', () => {
		const db = createTestDb();

		const first = joinByInvite(db, null, { displayName: 'Ana' }, NOW);
		if (!first.ok) throw new Error(first.error.message);
		const friend = joinByInvite(db, first.value.id, { displayName: 'Bob' }, NOW + 1);

		expect(first.value).toMatchObject({ isAdmin: true, username: null });
		expect(friend).toMatchObject({ ok: true, value: { isAdmin: false, username: null } });
		expect(db.select().from(users).where(eq(users.isAdmin, true)).all()).toHaveLength(1);
	});

	it('still answers at once, not with a promise, when no username and password are given', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const joined = joinByInvite(db, ana.id, { displayName: 'Bob' }, NOW);

		expect(joined).not.toBeInstanceOf(Promise);
		expect(joined.ok).toBe(true);
		expect(scryptCalls.count).toBe(0);
		expect(db.select().from(passwords).all()).toEqual([]);
	});
});

describe('joinByInvite with a username and password', () => {
	const PASSWORD = 'tomato soup 42';
	const bob = { displayName: ' Bob ', credentials: { username: ' Bob.B ', password: PASSWORD } };
	const code = async (pending: ReturnType<typeof joinByInvite>) => {
		const joined = await pending;
		return joined.ok ? 'ok' : joined.error.code;
	};

	it('creates the person, their friendship and their way to sign in together', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const joined = await joinByInvite(db, ana.id, { ...bob, tz: 'Europe/Sofia' }, NOW);

		expect(joined).toMatchObject({
			ok: true,
			value: { displayName: 'Bob', username: 'bob.b', isAdmin: false, tz: 'Europe/Sofia' }
		});
		if (!joined.ok) return;
		expect(scryptCalls.count).toBe(1);
		expect(areFriends(db, joined.value.id, ana.id)).toBe(true);
		expect(db.select().from(passwords).all()).toEqual([
			{
				userId: joined.value.id,
				hash: expect.stringMatching(/^scrypt\$/) as string,
				updatedAt: NOW
			}
		]);
		// A person, never their password or its hash.
		expect(JSON.stringify(joined)).not.toContain(PASSWORD);
		expect(JSON.stringify(joined)).not.toContain('scrypt');
		const signedIn = await verifySignIn(
			db,
			{ username: 'BOB.B', password: PASSWORD },
			'192.0.2.1',
			NOW
		);
		expect(signedIn).toMatchObject({ ok: true, value: { id: joined.value.id } });
	});

	it('makes the first account the owner, and only the first', async () => {
		const db = createTestDb();

		const first = await joinByInvite(db, null, bob, NOW);
		const second = await joinByInvite(
			db,
			null,
			{ displayName: 'Mira', credentials: { username: 'mira', password: PASSWORD } },
			NOW + 1
		);

		expect(first).toMatchObject({ ok: true, value: { username: 'bob.b', isAdmin: true } });
		expect(second).toMatchObject({ ok: false, error: { code: 'invite_invalid' } });
		// The second was refused before anything was hashed for it.
		expect(scryptCalls.count).toBe(1);
		expect(db.select().from(users).all()).toHaveLength(1);
	});

	it('lets only one of two people opening the setup link at once become the first account', async () => {
		const db = createTestDb();

		const results = await Promise.all([
			joinByInvite(db, null, bob, NOW),
			joinByInvite(
				db,
				null,
				{ displayName: 'Mira', credentials: { username: 'mira', password: PASSWORD } },
				NOW
			)
		]);

		expect(results.map((joined) => (joined.ok ? 'ok' : joined.error.code)).sort()).toEqual([
			'invite_invalid',
			'ok'
		]);
		expect(db.select().from(users).all()).toMatchObject([{ isAdmin: true }]);
		expect(db.select().from(passwords).all()).toHaveLength(1);
	});

	it('refuses a bad name, username or password with its reason, hashing nothing and creating nobody', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
		const attempt = (displayName: string, username: string, password: string) =>
			code(joinByInvite(db, ana.id, { displayName, credentials: { username, password } }, NOW));

		expect(await attempt('  ', 'bob.b', PASSWORD)).toBe('name_empty');
		expect(await attempt('x'.repeat(41), 'bob.b', PASSWORD)).toBe('name_too_long');
		expect(await attempt('Bob', '', PASSWORD)).toBe('username_empty');
		expect(await attempt('Bob', 'bo', PASSWORD)).toBe('username_length');
		expect(await attempt('Bob', 'bob b', PASSWORD)).toBe('username_characters');
		expect(await attempt('Bob', 'b\u043eb', PASSWORD)).toBe('username_mixed_scripts');
		expect(await attempt('Bob', 'catchup', PASSWORD)).toBe('username_taken');
		// Somebody has it already, however it is typed.
		expect(await attempt('Bob', ' ANA.M', PASSWORD)).toBe('username_taken');
		expect(await attempt('Bob', 'bob.b', 'short')).toBe('password_too_short');
		expect(await attempt('Bob', 'bob.b', 'x'.repeat(201))).toBe('password_too_long');
		expect(await attempt('Bob', 'bob.builder', 'Bob.Builder')).toBe('password_is_name');
		// The name as it would be stored, trimmed.
		expect(await attempt(' Bob Builds ', 'bob.b', 'bob builds')).toBe('password_is_name');

		expect(scryptCalls.count).toBe(0);
		expect(db.select().from(users).all()).toHaveLength(1);
		expect(db.select().from(friendships).all()).toEqual([]);
		expect(db.select().from(passwords).all()).toEqual([]);
	});

	it('refuses an over-long username or password by its length as typed, without normalising or hashing it', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const codes: string[] = [];
		const attempt = async (username: string, password: string) => {
			codes.push(
				await code(
					joinByInvite(db, ana.id, { displayName: 'Bob', credentials: { username, password } }, NOW)
				)
			);
		};

		const longest = await longestNormalised(async () => {
			await attempt('bob.b', FLOOD);
			await attempt(FLOOD, PASSWORD);
		});

		expect(codes).toEqual(['password_too_long', 'username_length']);
		expect(scryptCalls.count).toBe(0);
		expect(longest).toBeLessThan(100);
		expect(db.select().from(users).all()).toHaveLength(1);
	});

	it('creates nobody when the username is taken while the password is being hashed', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const pending = joinByInvite(db, ana.id, bob, NOW);
		// Lands while `pending` is hashing: the look before the hash saw nobody with it.
		db.update(users).set({ username: 'bob.b' }).where(eq(users.id, ana.id)).run();

		expect(await pending).toEqual({
			ok: false,
			error: { code: 'username_taken', message: 'That one is taken. Pick another' }
		});
		// The unique index decided, and the whole transaction went: no person, friendship or hash.
		expect(
			db
				.select()
				.from(users)
				.all()
				.map((user) => user.id)
		).toEqual([ana.id]);
		expect(db.select().from(friendships).all()).toEqual([]);
		expect(db.select().from(passwords).all()).toEqual([]);
	});

	it('gives the username to one of two people who choose it at once, and creates only that one', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const results = await Promise.all([
			joinByInvite(db, ana.id, bob, NOW),
			joinByInvite(
				db,
				ana.id,
				{ displayName: 'Bobby', credentials: { username: 'BOB.B', password: PASSWORD } },
				NOW
			)
		]);

		expect(results.map((joined) => (joined.ok ? 'ok' : joined.error.code)).sort()).toEqual([
			'ok',
			'username_taken'
		]);
		expect(db.select().from(users).all()).toHaveLength(2);
		expect(db.select().from(friendships).all()).toHaveLength(1);
		expect(db.select().from(passwords).all()).toHaveLength(1);
	});

	it('leaves no person behind when the friendship cannot be made', async () => {
		const db = createTestDb();

		await expect(joinByInvite(db, 'no-such-inviter', bob, NOW)).rejects.toThrow(/FOREIGN KEY/);

		expect(db.select().from(users).all()).toEqual([]);
		expect(db.select().from(passwords).all()).toEqual([]);
	});

	it('is refused, creating nobody, while the server is hashing as much as it will', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const occupying = Array.from({ length: HASHES_AT_ONCE + HASHES_WAITING }, () =>
			withHashSlot(() => held)
		);

		expect(await joinByInvite(db, ana.id, bob, NOW)).toEqual({
			ok: false,
			error: { code: 'refused', message: 'Catchup is busy right now. Try again in a moment.' }
		});
		release();
		await Promise.all(occupying);

		expect(db.select().from(users).all()).toHaveLength(1);
		expect(await code(joinByInvite(db, ana.id, bob, NOW))).toBe('ok');
	});
});
