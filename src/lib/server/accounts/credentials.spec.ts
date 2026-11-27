import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	CHANGE_PASSWORD_TRIES,
	CHANGE_PASSWORD_WINDOW_MS,
	changePassword,
	checkCredentials,
	isUsernameTaken,
	setCredentials
} from '#lib/server/accounts/credentials.ts';
import {
	FLOOD,
	hashAtCost,
	longestNormalised,
	scryptCalls
} from '#lib/server/accounts/fixtures.ts';
import { HASHES_AT_ONCE, HASHES_WAITING, withHashSlot } from '#lib/server/accounts/hash-gate.ts';
import { verifyInSlot } from '#lib/server/accounts/hash.ts';
import { PASSWORD_MAX_TYPED } from '#lib/server/accounts/password-rules.ts';
import { USERNAME_MAX_TYPED } from '#lib/server/accounts/usernames.ts';
import { createDeviceLink, redeemDeviceLink } from '#lib/server/auth/device-links.ts';
import { createSession, getUserBySessionToken } from '#lib/server/auth/sessions.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { deviceLinks, passwords, pushSubscriptions, users } from '#lib/server/db/schema.ts';
import { newId } from '#lib/server/ids.ts';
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
const PASSWORD = 'tomato soup 42';
const BUSY = { code: 'refused', message: 'Catchup is busy right now. Try again in a moment.' };

beforeEach(() => {
	resetRateLimits();
	scryptCalls.reset();
});

const person = (db: Db, id: string) => db.select().from(users).where(eq(users.id, id)).get()!;
const storedHash = (db: Db, id: string) =>
	db.select().from(passwords).where(eq(passwords.userId, id)).get()?.hash ?? null;
const passwordIs = async (db: Db, id: string, password: string) =>
	(await verifyInSlot(storedHash(db, id), password)).matches;

/** A person who already has a username and `PASSWORD`. */
async function withAccount(db: Db, displayName: string, username: string) {
	const created = insertUser(db, { displayName }, NOW);
	const set = await setCredentials(db, created.id, { username, password: PASSWORD }, NOW);
	if (!set.ok) throw new Error(set.error.message);
	scryptCalls.count = 0;
	return set.value;
}

/** Takes both slots and the whole queue until the returned function is called. */
function fillTheGate() {
	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	const occupying = Array.from({ length: HASHES_AT_ONCE + HASHES_WAITING }, () =>
		withHashSlot(() => held)
	);
	return async () => {
		release();
		await Promise.all(occupying);
	};
}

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

describe('checkCredentials', () => {
	it('returns the username and password as they will be stored and hashed', () => {
		const db = createTestDb();

		expect(
			checkCredentials(db, { username: ' Bob.B ', password: 'ｐａｓｓｗｏｒｄ' }, 'Bob')
		).toEqual({
			ok: true,
			value: { username: 'bob.b', password: 'password' }
		});
	});

	it('refuses a username somebody has, however it is typed, and a reserved one', async () => {
		const db = createTestDb();
		await withAccount(db, 'Ana', 'ana.m');
		const code = (username: string) => {
			const checked = checkCredentials(db, { username, password: PASSWORD }, 'Bob');
			return checked.ok ? 'accepted' : checked.error.code;
		};

		expect(code('ana.m')).toBe('username_taken');
		expect(code(' ANA.M')).toBe('username_taken');
		expect(code('ＡＮＡ.Ｍ')).toBe('username_taken');
		expect(code('support')).toBe('username_taken');
		expect(code('ana.n')).toBe('accepted');
	});

	it('refuses a password that is the username or the name it is for', () => {
		const db = createTestDb();
		const code = (password: string) => {
			const checked = checkCredentials(db, { username: 'bob.builder', password }, 'Bob Builds');
			return checked.ok ? 'accepted' : checked.error.code;
		};

		expect(code('Bob.Builder')).toBe('password_is_name');
		expect(code('bob builds')).toBe('password_is_name');
		expect(code('short')).toBe('password_too_short');
	});
});

describe('setCredentials', () => {
	it('gives a person their username, stored normalised, and a password that verifies', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana', phone: '+15550100' }, NOW);
		const session = createSession(db, ana.id, NOW);

		const set = await setCredentials(db, ana.id, { username: ' Ana.M ', password: PASSWORD }, NOW);

		expect(set).toEqual({ ok: true, value: { ...ana, username: 'ana.m' } });
		expect(person(db, ana.id).username).toBe('ana.m');
		expect(await passwordIs(db, ana.id, PASSWORD)).toBe(true);
		expect(await passwordIs(db, ana.id, PASSWORD + '!')).toBe(false);
		expect(db.select().from(passwords).all()).toEqual([
			{
				userId: ana.id,
				hash: expect.stringMatching(/^scrypt\$16384\$8\$1\$/) as string,
				updatedAt: NOW
			}
		]);
		// Nobody is signed out: there was no password that somebody else could have known.
		expect(getUserBySessionToken(db, session)?.user.id).toBe(ana.id);
	});

	it('returns the person without the password or its hash', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const set = await setCredentials(db, ana.id, { username: 'ana.m', password: PASSWORD }, NOW);

		const returned = JSON.stringify(set);
		expect(returned).not.toContain(PASSWORD);
		expect(returned).not.toContain('scrypt');
		expect(returned).not.toContain(storedHash(db, ana.id)!.split('$')[5]);
	});

	it('refuses a bad username or password with its reason, hashing and writing nothing', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana Maria' }, NOW);
		const code = async (username: string, password: string) => {
			const set = await setCredentials(db, ana.id, { username, password }, NOW);
			return set.ok ? 'accepted' : set.error.code;
		};

		expect(await code('', PASSWORD)).toBe('username_empty');
		expect(await code('an', PASSWORD)).toBe('username_length');
		expect(await code('ana maria', PASSWORD)).toBe('username_characters');
		expect(await code('.ana', PASSWORD)).toBe('username_start');
		expect(await code('m\u0430ria', PASSWORD)).toBe('username_mixed_scripts');
		expect(await code('admin', PASSWORD)).toBe('username_taken');
		expect(await code('ana.m', 'short')).toBe('password_too_short');
		expect(await code('ana.m', 'x'.repeat(201))).toBe('password_too_long');
		expect(await code('ana.m', 'ANA.M')).toBe('password_too_short');
		expect(await code('ana.maria', 'Ana.Maria')).toBe('password_is_name');
		expect(await code('ana.m', 'ana maria')).toBe('password_is_name');

		expect(scryptCalls.count).toBe(0);
		expect(person(db, ana.id).username).toBeNull();
		expect(db.select().from(passwords).all()).toEqual([]);
	});

	it('refuses over-long text by its length as typed, without normalising or hashing it', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const codes: string[] = [];
		const attempt = async (username: string, password: string) => {
			const set = await setCredentials(db, ana.id, { username, password }, NOW);
			codes.push(set.ok ? 'accepted' : set.error.code);
		};

		const longest = await longestNormalised(async () => {
			await attempt('ana.m', FLOOD);
			await attempt(FLOOD, PASSWORD);
			await attempt('ana.m', 'x'.repeat(PASSWORD_MAX_TYPED + 1));
			await attempt('a'.repeat(USERNAME_MAX_TYPED + 1), PASSWORD);
		});

		expect(codes).toEqual([
			'password_too_long',
			'username_length',
			'password_too_long',
			'username_length'
		]);
		expect(scryptCalls.count).toBe(0);
		// Only the short username (and the name it is compared with) were ever normalised.
		expect(longest).toBeLessThanOrEqual(USERNAME_MAX_TYPED);
		expect(person(db, ana.id).username).toBeNull();
	});

	it('answers "taken", without a hash, for a username somebody has', async () => {
		const db = createTestDb();
		await withAccount(db, 'Ana', 'ana.m');
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);

		const set = await setCredentials(db, bob.id, { username: 'ANA.M', password: PASSWORD }, NOW);

		expect(set).toEqual({
			ok: false,
			error: { code: 'username_taken', message: 'That one is taken. Pick another' }
		});
		expect(scryptCalls.count).toBe(0);
		expect(person(db, bob.id).username).toBeNull();
	});

	it('lets the unique index decide when two people choose the same username at once', async () => {
		const db = createTestDb();
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);

		// Both pass the look before the hash: nobody has the username yet.
		const results = await Promise.all([
			setCredentials(db, bob.id, { username: 'sunny', password: 'the password of bob' }, NOW),
			setCredentials(db, mira.id, { username: 'Sunny', password: 'the password of mira' }, NOW)
		]);

		expect(scryptCalls.count).toBe(2);
		expect(results.map((result) => (result.ok ? 'ok' : result.error.code)).sort()).toEqual([
			'ok',
			'username_taken'
		]);
		const [winner, loser] = results[0].ok ? [bob, mira] : [mira, bob];
		expect(person(db, winner.id).username).toBe('sunny');
		// Nothing of the loser's transaction was kept: no username, no password.
		expect(person(db, loser.id).username).toBeNull();
		expect(
			db
				.select()
				.from(passwords)
				.all()
				.map((row) => row.userId)
		).toEqual([winner.id]);
	});

	it('is for a person who has no username: a second call changes nothing', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');

		const again = await setCredentials(
			db,
			ana.id,
			{ username: 'ana.new', password: 'another password' },
			NOW + 1
		);

		expect(again).toMatchObject({ ok: false, error: { code: 'already_set' } });
		expect(scryptCalls.count).toBe(0);
		expect(person(db, ana.id).username).toBe('ana.m');
		expect(await passwordIs(db, ana.id, PASSWORD)).toBe(true);
	});

	it('writes for only one of two calls for the same person made at once', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const typed = [
			{ username: 'ana.one', password: 'the first password' },
			{ username: 'ana.two', password: 'the second password' }
		];

		// Both hash at once; whichever finishes first is the one that writes.
		const results = await Promise.all(typed.map((one) => setCredentials(db, ana.id, one, NOW)));

		expect(results.map((result) => (result.ok ? 'ok' : result.error.code)).sort()).toEqual([
			'already_set',
			'ok'
		]);
		const [won, lost] = results[0].ok ? typed : [typed[1], typed[0]];
		expect(person(db, ana.id).username).toBe(won.username);
		expect(await passwordIs(db, ana.id, won.password)).toBe(true);
		expect(await passwordIs(db, ana.id, lost.password)).toBe(false);
	});

	it('says so when the person does not exist, also if they went while the hash was made', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const nobody = await setCredentials(
			db,
			'nobody',
			{ username: 'ana.m', password: PASSWORD },
			NOW
		);
		const pending = setCredentials(db, ana.id, { username: 'ana.m', password: PASSWORD }, NOW);
		db.delete(users).where(eq(users.id, ana.id)).run();

		expect(nobody).toMatchObject({ ok: false, error: { code: 'user_not_found' } });
		expect(await pending).toMatchObject({ ok: false, error: { code: 'user_not_found' } });
		expect(db.select().from(passwords).all()).toEqual([]);
	});

	it('is refused, writing nothing, while the server is hashing as much as it will', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const release = fillTheGate();

		const set = await setCredentials(db, ana.id, { username: 'ana.m', password: PASSWORD }, NOW);

		expect(set).toEqual({ ok: false, error: BUSY });
		expect(scryptCalls.count).toBe(0);
		expect(person(db, ana.id).username).toBeNull();
		await release();
		expect(
			(await setCredentials(db, ana.id, { username: 'ana.m', password: PASSWORD }, NOW)).ok
		).toBe(true);
	});

	it('passes a database failure on without the username, the password or the hash in it', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		db.run(sql`DROP TABLE passwords`);

		const failure = await setCredentials(
			db,
			ana.id,
			{ username: 'a.secret.username', password: 'a very secret password' },
			NOW
		).then(
			() => null,
			(error: Error) => error
		);

		expect(failure).toBeInstanceOf(Error);
		const said = `${failure?.message}\n${failure?.stack}\n${JSON.stringify(failure)}`;
		expect(said).not.toContain('a.secret.username');
		expect(said).not.toContain('a very secret password');
		expect(said).not.toContain('scrypt$');
		// The username written just before the failure went with the transaction.
		expect(person(db, ana.id).username).toBeNull();
	});
});

describe('isUsernameTaken', () => {
	it('recognises the unique index on usernames refusing, and nothing else', () => {
		const db = createTestDb();
		insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const caught = (work: () => unknown) => {
			try {
				work();
			} catch (error) {
				return error;
			}
			return undefined;
		};

		const taken = caught(() =>
			db.update(users).set({ username: 'ana.m' }).where(eq(users.id, bob.id)).run()
		);
		const otherColumn = caught(() =>
			db
				.update(users)
				.set({ inviteToken: bob.inviteToken })
				.where(eq(users.username, 'ana.m'))
				.run()
		);

		expect(isUsernameTaken(taken)).toBe(true);
		// It names the column and carries no value.
		expect((taken as Error).message).toBe('UNIQUE constraint failed: users.username');
		expect(isUsernameTaken(otherColumn)).toBe(false);
		expect(isUsernameTaken(new Error('users.username'))).toBe(false);
		expect(isUsernameTaken(undefined)).toBe(false);
	});
});

describe('changePassword', () => {
	const NEXT = 'pumpkin soup 43';

	it('replaces the password when the current one is right', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');
		const session = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;

		const changed = await changePassword(
			db,
			ana.id,
			{ current: PASSWORD, next: NEXT, keepSessionId: session.id },
			NOW + MINUTE
		);

		expect(changed).toEqual({ ok: true, value: undefined });
		// One hash to verify the current password, one for the new.
		expect(scryptCalls.count).toBe(2);
		expect(await passwordIs(db, ana.id, NEXT)).toBe(true);
		expect(await passwordIs(db, ana.id, PASSWORD)).toBe(false);
		expect(db.select().from(passwords).get()?.updatedAt).toBe(NOW + MINUTE);
	});

	it('signs out every other session of that person and deletes all their unused sign-in links', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');
		const bob = await withAccount(db, 'Bob', 'bob.b');
		const here = createSession(db, ana.id, NOW);
		const phone = createSession(db, ana.id, NOW);
		const laptop = createSession(db, ana.id, NOW);
		const bobs = createSession(db, bob.id, NOW);
		const idOf = (token: string) => getUserBySessionToken(db, token)!.session.id;
		subscribe(db, ana.id, idOf(here));
		subscribe(db, ana.id, idOf(phone));
		subscribe(db, bob.id, idOf(bobs));
		// Every kind of link: for another device, typed code, the install code of a session that
		// is signed out, and the install code of the session that stays.
		const forDevice = createDeviceLink(db, ana.id, { ttlMs: 15 * MINUTE }, NOW);
		const typedCode = createDeviceLink(db, ana.id, { ttlMs: 10 * MINUTE, short: true }, NOW);
		const phoneInstall = createDeviceLink(
			db,
			ana.id,
			{ ttlMs: MINUTE, sessionId: idOf(phone) },
			NOW
		);
		const hereInstall = createDeviceLink(db, ana.id, { ttlMs: MINUTE, sessionId: idOf(here) }, NOW);
		const used = createDeviceLink(db, ana.id, { ttlMs: MINUTE }, NOW);
		redeemDeviceLink(db, used, NOW);
		const bobsLink = createDeviceLink(db, bob.id, { ttlMs: 15 * MINUTE }, NOW);
		const hereId = idOf(here);
		const bobsId = idOf(bobs);

		const changed = await changePassword(
			db,
			ana.id,
			{ current: PASSWORD, next: NEXT, keepSessionId: hereId },
			NOW + 1
		);

		expect(changed.ok).toBe(true);
		expect(getUserBySessionToken(db, here)?.session.id).toBe(hereId);
		expect(getUserBySessionToken(db, phone)).toBeNull();
		expect(getUserBySessionToken(db, laptop)).toBeNull();
		expect(getUserBySessionToken(db, bobs)?.user.id).toBe(bob.id);
		// A signed-out device gets no more notifications; the one that stays keeps its own.
		const subscribed = db
			.select({ sessionId: pushSubscriptions.sessionId })
			.from(pushSubscriptions);
		expect(
			subscribed
				.all()
				.map((row) => row.sessionId)
				.sort()
		).toEqual([hereId, bobsId].sort());
		for (const link of [forDevice, typedCode, phoneInstall, hereInstall]) {
			expect(redeemDeviceLink(db, link, NOW + 2)).toBeNull();
		}
		// The used one stays as a record until cleanup; Bob's is untouched.
		expect(db.select().from(deviceLinks).where(eq(deviceLinks.userId, ana.id)).all()).toHaveLength(
			1
		);
		expect(redeemDeviceLink(db, bobsLink, NOW + 2)?.id).toBe(bob.id);
	});

	it('signs out every session when none is named as the one to keep', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');
		const sessions = [createSession(db, ana.id, NOW), createSession(db, ana.id, NOW)];

		const changed = await changePassword(
			db,
			ana.id,
			{ current: PASSWORD, next: NEXT, keepSessionId: null },
			NOW + 1
		);

		expect(changed.ok).toBe(true);
		expect(sessions.map((token) => getUserBySessionToken(db, token))).toEqual([null, null]);
	});

	it('changes nothing when the current password is wrong', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');
		const other = createSession(db, ana.id, NOW);
		const link = createDeviceLink(db, ana.id, { ttlMs: 15 * MINUTE }, NOW);
		const before = storedHash(db, ana.id);

		const changed = await changePassword(
			db,
			ana.id,
			{ current: 'not the password', next: NEXT, keepSessionId: null },
			NOW + 1
		);

		expect(changed).toEqual({
			ok: false,
			error: { code: 'wrong_current', message: "That's not your current password" }
		});
		// The new password is not hashed for nothing.
		expect(scryptCalls.count).toBe(1);
		expect(storedHash(db, ana.id)).toBe(before);
		expect(getUserBySessionToken(db, other)?.user.id).toBe(ana.id);
		expect(redeemDeviceLink(db, link, NOW + 2)?.id).toBe(ana.id);
	});

	it('refuses a new password that breaks the rules before hashing anything', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana Maria', 'ana.m');
		const code = async (next: string) => {
			const changed = await changePassword(
				db,
				ana.id,
				{ current: PASSWORD, next, keepSessionId: null },
				NOW
			);
			return changed.ok ? 'changed' : changed.error.code;
		};

		expect(await code('short')).toBe('password_too_short');
		expect(await code('x'.repeat(201))).toBe('password_too_long');
		expect(await code('ANA MARIA')).toBe('password_is_name');
		expect(scryptCalls.count).toBe(0);
		expect(await passwordIs(db, ana.id, PASSWORD)).toBe(true);
	});

	it('is not for a person without a password, or for nobody', async () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const named = insertUser(db, { displayName: 'Bob', username: 'bob.b' }, NOW);
		const input = { current: PASSWORD, next: NEXT, keepSessionId: null };

		expect(await changePassword(db, ana.id, input, NOW)).toEqual({
			ok: false,
			error: { code: 'no_password', message: 'Choose a username and password first' }
		});
		expect(await changePassword(db, named.id, input, NOW)).toMatchObject({
			ok: false,
			error: { code: 'no_password' }
		});
		expect(await changePassword(db, 'nobody', input, NOW)).toMatchObject({
			ok: false,
			error: { code: 'user_not_found' }
		});
		expect(scryptCalls.count).toBe(0);
		expect(db.select().from(passwords).all()).toEqual([]);
	});

	it('refuses every try, the right one included and without a hash, after five wrong ones in ten minutes', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');
		const bob = await withAccount(db, 'Bob', 'bob.b');
		const attempt = (userId: string, current: string, now: number) =>
			changePassword(db, userId, { current, next: NEXT, keepSessionId: null }, now);

		for (let i = 0; i < CHANGE_PASSWORD_TRIES; i++) {
			expect(await attempt(ana.id, `wrong guess ${i}`, NOW + i)).toMatchObject({
				ok: false,
				error: { code: 'wrong_current' }
			});
		}
		scryptCalls.count = 0;

		expect(await attempt(ana.id, PASSWORD, NOW + 10)).toEqual({
			ok: false,
			error: { code: 'refused', message: 'Too many wrong tries. Wait 10 minutes, then try again.' }
		});
		expect(await attempt(ana.id, PASSWORD, NOW + CHANGE_PASSWORD_WINDOW_MS - 1)).toMatchObject({
			ok: false,
			error: { code: 'refused' }
		});
		expect(scryptCalls.count).toBe(0);
		expect(await passwordIs(db, ana.id, PASSWORD)).toBe(true);

		// The limit is that person's alone, and ends ten minutes after their first wrong try.
		expect((await attempt(bob.id, PASSWORD, NOW + 10)).ok).toBe(true);
		expect((await attempt(ana.id, PASSWORD, NOW + CHANGE_PASSWORD_WINDOW_MS)).ok).toBe(true);
	});

	it('stops hashing once the limit is reached while tries for that person wait their turn', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');

		// All eight arrive before any has been counted: two hash, six wait.
		const results = await Promise.all(
			Array.from({ length: 8 }, async (_, i) => {
				const changed = await changePassword(
					db,
					ana.id,
					{ current: `wrong guess ${i}`, next: NEXT, keepSessionId: null },
					NOW
				);
				return changed.ok ? 'changed' : changed.error.code;
			})
		);

		// At most one beyond the limit is hashed (the one that started while the fifth was running).
		expect(scryptCalls.count).toBeLessThanOrEqual(CHANGE_PASSWORD_TRIES + 1);
		expect(results.filter((result) => result === 'wrong_current')).toHaveLength(scryptCalls.count);
		expect(results.filter((result) => result === 'refused')).toHaveLength(8 - scryptCalls.count);
		expect(await passwordIs(db, ana.id, PASSWORD)).toBe(true);
	});

	it('answers "wrong" without a hash for a current password that could be nobody’s, and counts it', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');
		const answers: string[] = [];
		const attempt = async (current: string, next: string, now: number) => {
			const changed = await changePassword(db, ana.id, { current, next, keepSessionId: null }, now);
			answers.push(changed.ok ? 'changed' : changed.error.code);
		};

		const longest = await longestNormalised(async () => {
			await attempt(FLOOD, NEXT, NOW);
			await attempt('', NEXT, NOW + 1);
			await attempt('x'.repeat(201), NEXT, NOW + 2);
			// The new password is looked at first, and by its typed length first.
			await attempt(PASSWORD, FLOOD, NOW + 3);
			await attempt(FLOOD, NEXT, NOW + 4);
			await attempt(FLOOD, NEXT, NOW + 5);
		});

		expect(answers).toEqual([
			'wrong_current',
			'wrong_current',
			'wrong_current',
			'password_too_long',
			'wrong_current',
			'wrong_current'
		]);
		expect(scryptCalls.count).toBe(0);
		expect(longest).toBeLessThanOrEqual(PASSWORD_MAX_TYPED);
		// Five of those were wrong tries at the current password: the sixth is refused.
		const sixth = await changePassword(
			db,
			ana.id,
			{ current: PASSWORD, next: NEXT, keepSessionId: null },
			NOW + 6
		);
		expect(sixth).toMatchObject({ ok: false, error: { code: 'refused' } });
	});

	it('counts only wrong tries: any number of right ones is fine', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');
		const passwordNumber = (i: number) => (i === 0 ? PASSWORD : `soup of the day ${i}`);

		for (let i = 0; i < CHANGE_PASSWORD_TRIES + 2; i++) {
			const changed = await changePassword(
				db,
				ana.id,
				{ current: passwordNumber(i), next: passwordNumber(i + 1), keepSessionId: null },
				NOW + i
			);
			expect(changed.ok).toBe(true);
		}
	});

	it('is refused, counting and changing nothing, while the server is hashing as much as it will', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');
		const attempt = (current: string) =>
			changePassword(db, ana.id, { current, next: NEXT, keepSessionId: null }, NOW);
		const release = fillTheGate();

		for (let i = 0; i < CHANGE_PASSWORD_TRIES + 1; i++) {
			expect(await attempt('a wrong guess')).toEqual({ ok: false, error: BUSY });
		}
		expect(scryptCalls.count).toBe(0);
		await release();

		// None of those was counted as a wrong try.
		expect((await attempt(PASSWORD)).ok).toBe(true);
	});

	it('does not overwrite a password that was reset while the current one was being checked', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');
		const session = createSession(db, ana.id, NOW);
		const resetTo = await hashAtCost('set by a reset link', { N: 2 ** 14, r: 8, p: 1 });

		const pending = changePassword(
			db,
			ana.id,
			{ current: PASSWORD, next: NEXT, keepSessionId: null },
			NOW
		);
		// Lands while `pending` is hashing: what was typed as "current" is now the old password.
		db.update(passwords).set({ hash: resetTo }).where(eq(passwords.userId, ana.id)).run();

		expect(await pending).toMatchObject({ ok: false, error: { code: 'wrong_current' } });
		expect(storedHash(db, ana.id)).toBe(resetTo);
		expect(getUserBySessionToken(db, session)?.user.id).toBe(ana.id);
	});

	it('never gives a password or a hash back', async () => {
		const db = createTestDb();
		const ana = await withAccount(db, 'Ana', 'ana.m');
		const attempt = (current: string, next: string) =>
			changePassword(db, ana.id, { current, next, keepSessionId: null }, NOW);

		const results = [
			await attempt('a wrong guess', NEXT),
			await attempt(PASSWORD, 'short'),
			await attempt(PASSWORD, NEXT)
		];

		const returned = JSON.stringify(results);
		for (const secret of [PASSWORD, NEXT, 'a wrong guess', 'scrypt']) {
			expect(returned).not.toContain(secret);
		}
	});
});
