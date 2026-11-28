import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FLOOD, longestNormalised, scryptCalls } from '#lib/server/accounts/fixtures.ts';
import {
	busy,
	HASHES_AT_ONCE,
	HASHES_WAITING,
	withHashSlot
} from '#lib/server/accounts/hash-gate.ts';
import { verifySignIn } from '#lib/server/accounts/verify-sign-in.ts';
import { UNKNOWN_ADDRESS } from '#lib/server/client-address.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { friendships, passwords, users } from '#lib/server/db/schema.ts';
import { areFriends } from '#lib/server/friends/index.ts';
import {
	BAD_INVITE_LIMIT,
	BAD_INVITE_WINDOW_MS,
	findUserByInviteToken,
	INVITE_TAKEN_ADDRESS_LIMIT,
	INVITE_TAKEN_ADDRESS_WINDOW_MS,
	joinByInvite,
	lookUpInvite,
	rotateInviteToken,
	SIGN_UP_ADDRESS_LIMIT,
	signUp
} from '#lib/server/friends/invites.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

// The rules, not the cost: the cheapest hash the format allows. `hash.spec.ts` runs the real one.
vi.mock('#lib/server/accounts/scrypt-params.ts', () => ({ SCRYPT: { N: 2 ** 14, r: 8, p: 1 } }));

vi.mock('node:crypto', async (original) => {
	const { countingCrypto } = await import('#lib/server/accounts/fixtures.ts');
	return countingCrypto(await original<typeof import('node:crypto')>());
});
// Every username lookup `joinByInvite` makes, to tell "refused before the lookup" from "after".
const lookups = vi.hoisted(() => ({ count: 0 }));
vi.mock('#lib/server/accounts/credentials.ts', async (original) => {
	const actual = await original<typeof import('#lib/server/accounts/credentials.ts')>();
	return {
		...actual,
		usernameIsTaken: (...args: Parameters<typeof actual.usernameIsTaken>) => {
			lookups.count += 1;
			return actual.usernameIsTaken(...args);
		}
	};
});
vi.setConfig({ testTimeout: 30_000 });

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const ADDRESS = '203.0.113.7';
const SETUP = 'setup-token-for-tests';
const from = (clientAddress: string, setupToken: string | undefined = undefined) => ({
	clientAddress,
	setupToken
});

beforeEach(() => {
	resetRateLimits();
	scryptCalls.reset();
	lookups.count = 0;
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
	const PASSWORD = 'tomato soup 42';
	const bob = { displayName: ' Bob ', credentials: { username: ' Bob.B ', password: PASSWORD } };
	const code = async (pending: ReturnType<typeof joinByInvite>) => {
		const joined = await pending;
		return joined.ok ? 'ok' : joined.error.code;
	};

	it('creates the person, their friendship and their way to sign in together', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);

		const joined = await joinByInvite(db, ana.id, { ...bob, tz: 'Europe/Sofia' }, ADDRESS, NOW);

		expect(joined).toMatchObject({
			ok: true,
			value: { displayName: 'Bob', username: 'bob.b', isAdmin: false, tz: 'Europe/Sofia' }
		});
		if (!joined.ok) return;
		expect(scryptCalls.count).toBe(1);
		expect(joined.value.inviteToken).not.toBe(ana.inviteToken);
		expect(areFriends(db, joined.value.id, ana.id)).toBe(true);
		expect(areFriends(db, joined.value.id, mira.id)).toBe(false);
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

		const first = await joinByInvite(db, null, bob, ADDRESS, NOW);
		const second = await joinByInvite(
			db,
			null,
			{ displayName: 'Mira', credentials: { username: 'mira', password: PASSWORD } },
			ADDRESS,
			NOW + 1
		);

		expect(first).toMatchObject({ ok: true, value: { username: 'bob.b', isAdmin: true } });
		expect(second).toMatchObject({ ok: false, error: { code: 'invite_invalid' } });
		// The link is dead before anything typed is looked at.
		expect(await code(joinByInvite(db, null, { ...bob, displayName: ' ' }, ADDRESS, NOW + 2))).toBe(
			'invite_invalid'
		);
		// The second was refused before anything was hashed for it.
		expect(scryptCalls.count).toBe(1);
		expect(db.select().from(users).all()).toHaveLength(1);
		expect(db.select().from(friendships).all()).toHaveLength(0);
	});

	it('makes nobody who joins through a friend the owner', async () => {
		const db = createTestDb();
		const first = await joinByInvite(db, null, bob, ADDRESS, NOW);
		if (!first.ok) throw new Error(first.error.message);

		const friend = await joinByInvite(
			db,
			first.value.id,
			{ displayName: 'Mira', credentials: { username: 'mira', password: PASSWORD } },
			ADDRESS,
			NOW + 1
		);

		expect(friend).toMatchObject({ ok: true, value: { isAdmin: false } });
		expect(db.select().from(users).where(eq(users.isAdmin, true)).all()).toHaveLength(1);
	});

	it('lets only one of two people opening the setup link at once become the first account', async () => {
		const db = createTestDb();

		const results = await Promise.all([
			joinByInvite(db, null, bob, ADDRESS, NOW),
			joinByInvite(
				db,
				null,
				{ displayName: 'Mira', credentials: { username: 'mira', password: PASSWORD } },
				ADDRESS,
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
			code(
				joinByInvite(db, ana.id, { displayName, credentials: { username, password } }, ADDRESS, NOW)
			);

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
					joinByInvite(
						db,
						ana.id,
						{ displayName: 'Bob', credentials: { username, password } },
						ADDRESS,
						NOW
					)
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

		const pending = joinByInvite(db, ana.id, bob, ADDRESS, NOW);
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
			joinByInvite(db, ana.id, bob, ADDRESS, NOW),
			joinByInvite(
				db,
				ana.id,
				{ displayName: 'Bobby', credentials: { username: 'BOB.B', password: PASSWORD } },
				ADDRESS,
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

		await expect(joinByInvite(db, 'no-such-inviter', bob, ADDRESS, NOW)).rejects.toThrow(
			/FOREIGN KEY/
		);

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

		expect(await joinByInvite(db, ana.id, bob, ADDRESS, NOW)).toEqual({
			ok: false,
			error: { code: 'refused', message: 'Catchup is busy right now. Try again in a moment.' }
		});
		release();
		await Promise.all(occupying);

		expect(db.select().from(users).all()).toHaveLength(1);
		expect(await code(joinByInvite(db, ana.id, bob, ADDRESS, NOW))).toBe('ok');
	});
});

describe('joinByInvite: the limits on "taken" answers', () => {
	const PASSWORD = 'tomato soup 42';
	const limited = busy();
	const typed = (username: string, password = PASSWORD) => ({
		displayName: 'Mira',
		credentials: { username, password }
	});
	let counter = 0;
	const free = () => typed(`free.${(counter += 1)}`);
	const code = async (pending: ReturnType<typeof joinByInvite>) => {
		const joined = await pending;
		return joined.ok ? 'ok' : joined.error.code;
	};

	/** Ana, whose link is used, and Bob, whose username is asked about. */
	function withPeople() {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
		insertUser(db, { displayName: 'Bob', username: 'bob.b' }, NOW);
		return { db, ana };
	}
	const people = (db: Db) => db.select().from(users).all().length;

	it(`answers "taken" ${INVITE_TAKEN_ADDRESS_LIMIT} times an hour to one visitor, then busy, before the lookup or a hash, taken or not`, async () => {
		const { db, ana } = withPeople();
		for (let i = 0; i < INVITE_TAKEN_ADDRESS_LIMIT; i++) {
			expect(await code(joinByInvite(db, ana.id, typed('bob.b'), ADDRESS, NOW + i))).toBe(
				'username_taken'
			);
		}
		lookups.count = 0;

		expect(await joinByInvite(db, ana.id, typed('bob.b'), ADDRESS, NOW + 10)).toEqual(limited);
		expect(await joinByInvite(db, ana.id, free(), ADDRESS, NOW + 10)).toEqual(limited);
		expect(lookups.count).toBe(0);
		expect(scryptCalls.count).toBe(0);
		expect(people(db)).toBe(2);

		// Another visitor is not held up, and the hour passes.
		expect(await code(joinByInvite(db, ana.id, typed('bob.b'), '198.51.100.9', NOW + 10))).toBe(
			'username_taken'
		);
		expect(
			await code(
				joinByInvite(db, ana.id, typed('bob.b'), ADDRESS, NOW + INVITE_TAKEN_ADDRESS_WINDOW_MS)
			)
		).toBe('username_taken');
	});

	it('never counts somebody joining with a free username', async () => {
		const { db, ana } = withPeople();
		for (let i = 0; i < INVITE_TAKEN_ADDRESS_LIMIT + 2; i++) {
			expect(await code(joinByInvite(db, ana.id, free(), ADDRESS, NOW))).toBe('ok');
		}
		for (let i = 0; i < INVITE_TAKEN_ADDRESS_LIMIT; i++) {
			expect(await code(joinByInvite(db, ana.id, typed('bob.b'), ADDRESS, NOW))).toBe(
				'username_taken'
			);
		}
	});

	it('does not count what the rules refuse from the typed text alone, and says it before "taken"', async () => {
		const { db, ana } = withPeople();
		for (let i = 0; i < 10; i++) {
			// Taken, but the password reason comes first, without a lookup.
			expect(await code(joinByInvite(db, ana.id, typed('bob.b', 'short'), ADDRESS, NOW))).toBe(
				'password_too_short'
			);
			expect(await code(joinByInvite(db, ana.id, typed('x'), ADDRESS, NOW))).toBe(
				'username_length'
			);
			expect(await code(joinByInvite(db, ana.id, typed('catchup'), ADDRESS, NOW))).toBe(
				'username_taken'
			);
			expect(
				await code(joinByInvite(db, ana.id, { ...typed('bob.b'), displayName: ' ' }, ADDRESS, NOW))
			).toBe('name_empty');
		}
		expect(lookups.count).toBe(0);

		for (let i = 0; i < INVITE_TAKEN_ADDRESS_LIMIT; i++) {
			expect(await code(joinByInvite(db, ana.id, typed('bob.b'), ADDRESS, NOW))).toBe(
				'username_taken'
			);
		}
	});

	it('counts the addresses of one IPv6 /64 as one visitor', async () => {
		const { db, ana } = withPeople();
		for (let i = 1; i <= INVITE_TAKEN_ADDRESS_LIMIT; i++) {
			await joinByInvite(db, ana.id, typed('bob.b'), `2001:db8:aa:bb::${i}`, NOW);
		}

		expect(await joinByInvite(db, ana.id, typed('bob.b'), '2001:db8:aa:bb:ffff::9', NOW)).toEqual(
			limited
		);
		expect(await code(joinByInvite(db, ana.id, typed('bob.b'), '2001:db8:aa:bc::1', NOW))).toBe(
			'username_taken'
		);
	});

	it('checks the visitor on the setup link too', async () => {
		const { db, ana } = withPeople();
		for (let i = 0; i < INVITE_TAKEN_ADDRESS_LIMIT; i++) {
			await joinByInvite(db, ana.id, typed('bob.b'), ADDRESS, NOW);
		}
		const empty = createTestDb();

		expect(await joinByInvite(empty, null, free(), ADDRESS, NOW)).toEqual(limited);
		expect(people(empty)).toBe(0);
		expect(scryptCalls.count).toBe(0);
		expect(await joinByInvite(empty, null, free(), '198.51.100.9', NOW)).toMatchObject({
			ok: true,
			value: { isAdmin: true }
		});
	});

	it('has no limit for visitors whose address could not be read, and says so once, naming nothing', async () => {
		const { db, ana } = withPeople();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			for (let i = 0; i < INVITE_TAKEN_ADDRESS_LIMIT + 2; i++) {
				expect(await code(joinByInvite(db, ana.id, typed('bob.b'), UNKNOWN_ADDRESS, NOW))).toBe(
					'username_taken'
				);
			}
			expect(await code(joinByInvite(db, ana.id, free(), UNKNOWN_ADDRESS, NOW))).toBe('ok');

			expect(logged).toHaveBeenCalledTimes(1);
			const said = JSON.stringify(logged.mock.calls);
			expect(said).not.toContain('bob.b');
			expect(said).not.toContain(ana.inviteToken);
		} finally {
			logged.mockRestore();
		}
	});

	it('keeps its count apart from the sign-up page’s, both ways', async () => {
		const { db, ana } = withPeople();
		for (let i = 0; i < INVITE_TAKEN_ADDRESS_LIMIT; i++) {
			await joinByInvite(db, ana.id, typed('bob.b'), ADDRESS, NOW);
		}
		expect(await joinByInvite(db, ana.id, typed('bob.b'), ADDRESS, NOW)).toEqual(limited);
		for (let i = 0; i < SIGN_UP_ADDRESS_LIMIT; i++) {
			expect((await signUp(db, free(), ADDRESS, NOW)).ok).toBe(true);
		}

		const other = '198.51.100.9';
		for (let i = 0; i < SIGN_UP_ADDRESS_LIMIT; i++) {
			expect((await signUp(db, free(), other, NOW)).ok).toBe(true);
		}
		expect((await signUp(db, free(), other, NOW)).ok).toBe(false);
		for (let i = 0; i < INVITE_TAKEN_ADDRESS_LIMIT; i++) {
			expect(await code(joinByInvite(db, ana.id, typed('bob.b'), other, NOW))).toBe(
				'username_taken'
			);
		}
	});

	it('counts posts that arrive together one by one: no more than the limit reach the lookup', async () => {
		const { db, ana } = withPeople();
		const posts = INVITE_TAKEN_ADDRESS_LIMIT + 3;

		const results = await Promise.all(
			Array.from({ length: posts }, () => joinByInvite(db, ana.id, typed('bob.b'), ADDRESS, NOW))
		);

		expect(results.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
			...Array<string>(INVITE_TAKEN_ADDRESS_LIMIT).fill('username_taken'),
			...Array<string>(3).fill('refused')
		]);
		expect(results.slice(INVITE_TAKEN_ADDRESS_LIMIT)).toEqual(Array(3).fill(limited));
		expect(lookups.count).toBe(INVITE_TAKEN_ADDRESS_LIMIT);
		expect(scryptCalls.count).toBe(0);
	});
});
