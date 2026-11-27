import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	FLOOD,
	hashAtCost,
	longestNormalised,
	scryptCalls
} from '#lib/server/accounts/fixtures.ts';
import { HASHES_AT_ONCE, HASHES_WAITING, withHashSlot } from '#lib/server/accounts/hash-gate.ts';
import { PASSWORD_MAX_TYPED } from '#lib/server/accounts/password-rules.ts';
import { USERNAME_MAX_TYPED } from '#lib/server/accounts/usernames.ts';
import {
	SIGN_IN_ADDRESS_TRIES,
	SIGN_IN_ADDRESS_WINDOW_MS,
	SIGN_IN_DAILY_TRIES,
	SIGN_IN_DAILY_WINDOW_MS,
	SIGN_IN_TRIES,
	SIGN_IN_WINDOW_MS,
	verifySignIn
} from '#lib/server/accounts/verify-sign-in.ts';
import { UNKNOWN_ADDRESS } from '#lib/server/client-address.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { passwords, users } from '#lib/server/db/schema.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

// The rules, not the cost: the cheapest hash the format allows. `hash.spec.ts` runs the real one.
vi.mock('#lib/server/accounts/scrypt-params.ts', () => ({ SCRYPT: { N: 2 ** 14, r: 8, p: 1 } }));

vi.mock('node:crypto', async (original) => {
	const { countingCrypto } = await import('#lib/server/accounts/fixtures.ts');
	return countingCrypto(await original<typeof import('node:crypto')>());
});
vi.setConfig({ testTimeout: 30_000 });

const NOW = Date.UTC(2026, 10, 27, 12, 0);
const PASSWORD = 'tomato soup 42';
const CURRENT_COST = { N: 2 ** 14, r: 8, p: 1 };
const WRONG = { ok: false, error: { code: 'wrong', message: 'Wrong username or password' } };
const WAIT_TEN = 'Too many wrong tries. Wait 10 minutes, then try again.';
const WAIT_A_DAY =
	'Too many wrong tries today. Try again tomorrow, or ask the friend who invited you for a reset link.';
const WAIT_ADDRESS = 'Too many wrong tries from this connection. Wait 10 minutes, then try again.';
const BUSY = 'Catchup is busy right now. Try again in a moment.';

beforeEach(() => {
	resetRateLimits();
	scryptCalls.reset();
});

/** A person with a username and a password hashed at `cost`. */
async function account(
	db: Db,
	displayName: string,
	username: string,
	password = PASSWORD,
	cost = CURRENT_COST
) {
	const user = insertUser(db, { displayName, username }, NOW);
	const hash = await hashAtCost(password, cost);
	db.insert(passwords).values({ userId: user.id, hash, updatedAt: NOW }).run();
	scryptCalls.count = 0;
	return user;
}

const storedHash = (db: Db, id: string) =>
	db.select().from(passwords).where(eq(passwords.userId, id)).get()!.hash;

/** Each call from its own address unless one is given: no address limit gets in the way. */
let caller = 0;
function signIn(db: Db, username: string, password: string, now = NOW, address?: string) {
	return verifySignIn(db, { username, password }, address ?? `192.0.2.${caller++ % 250}`, now);
}

const outcome = async (pending: ReturnType<typeof verifySignIn>) => {
	const result = await pending;
	return result.ok ? 'ok' : `${result.error.code}: ${result.error.message}`;
};

describe('verifySignIn', () => {
	it('returns the person for their username and password, with one hash', async () => {
		const db = createTestDb();
		const ana = await account(db, 'Ana', 'ana.m');
		await account(db, 'Bob', 'bob.b', 'the password of bob');

		const signedIn = await signIn(db, 'ana.m', PASSWORD);

		expect(signedIn).toEqual({ ok: true, value: ana });
		expect(scryptCalls.count).toBe(1);
		// A person, never their hash.
		expect(JSON.stringify(signedIn)).not.toContain('scrypt');
	});

	it('takes the username however it is typed, and the password in any compatibility form', async () => {
		const db = createTestDb();
		const ana = await account(db, 'Ana', 'ana.m', 'café password');

		for (const username of ['ANA.M', '  Ana.m ', 'ａｎａ.ｍ']) {
			expect(await signIn(db, username, 'café password')).toMatchObject({
				ok: true,
				value: { id: ana.id }
			});
		}
		expect((await signIn(db, 'ana.m', 'cafe\u0301 ｐａｓｓｗｏｒｄ')).ok).toBe(true);
		// But the password itself is exact: case and spaces count.
		expect(await signIn(db, 'ana.m', 'Café password')).toEqual(WRONG);
		expect(await signIn(db, 'ana.m', 'café password ')).toEqual(WRONG);
	});

	it('gives one answer, after one hash, for a wrong password, an unknown username and a person with no password', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');
		insertUser(db, { displayName: 'Bob', username: 'bob.b' }, NOW);

		const answers = [];
		for (const [username, password] of [
			['ana.m', 'not the password'],
			['nobody.here', PASSWORD],
			['bob.b', PASSWORD],
			// Reserved names are nobody's, and treated like any other unknown username.
			['admin', PASSWORD]
		]) {
			scryptCalls.reset();
			answers.push(await signIn(db, username, password));
			expect(scryptCalls.count, username).toBe(1);
			// Each at the cost of a real one (here the cheap cost these specs run at).
			expect(scryptCalls.costs, username).toEqual([CURRENT_COST.N]);
		}

		expect(answers).toEqual([WRONG, WRONG, WRONG, WRONG]);
	});

	it('answers "wrong" without a hash for what could be nobody’s username or password', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');

		for (const [username, password] of [
			['', PASSWORD],
			['   ', PASSWORD],
			['ana m', PASSWORD],
			['an', PASSWORD],
			['ana.m@example.com', PASSWORD],
			['x'.repeat(5000), PASSWORD],
			['ana.m', ''],
			['ana.m', 'x'.repeat(201)]
		]) {
			expect(await signIn(db, username, password)).toEqual(WRONG);
		}
		expect(scryptCalls.count).toBe(0);
	});

	it('answers "wrong" for text longer than a username or password can need, without normalising or hashing it', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');
		const answers: unknown[] = [];

		const longest = await longestNormalised(async () => {
			answers.push(await signIn(db, 'ana.m', FLOOD));
			answers.push(await signIn(db, FLOOD, PASSWORD));
			answers.push(await signIn(db, 'ana.m', 'x'.repeat(PASSWORD_MAX_TYPED + 1)));
			answers.push(await signIn(db, 'a'.repeat(USERNAME_MAX_TYPED + 1), PASSWORD));
			answers.push(await signIn(db, FLOOD, FLOOD));
		});

		expect(answers).toEqual([WRONG, WRONG, WRONG, WRONG, WRONG]);
		expect(scryptCalls.count).toBe(0);
		// Not even the short half of an over-long pair was normalised.
		expect(longest).toBe(0);
	});

	it('counts over-long text against the address only, never against the username it names', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');
		const from = '203.0.113.30';

		for (let i = 0; i < SIGN_IN_ADDRESS_TRIES; i++) {
			expect(await signIn(db, 'ana.m', FLOOD, NOW + i, from)).toEqual(WRONG);
		}

		expect(await outcome(signIn(db, 'ana.m', PASSWORD, NOW + 30, from))).toBe(
			`refused: ${WAIT_ADDRESS}`
		);
		// Twenty of them named Ana's username, and it is not locked.
		expect((await signIn(db, 'ana.m', PASSWORD, NOW + 30, '203.0.113.31')).ok).toBe(true);
	});

	it('never signs in a person who has a password but no username, whatever is typed', async () => {
		const db = createTestDb();
		// Cannot come about through the app; written straight to the tables.
		const ghost = insertUser(db, { displayName: 'ghost' }, NOW);
		const hash = await hashAtCost(PASSWORD, CURRENT_COST);
		db.insert(passwords).values({ userId: ghost.id, hash, updatedAt: NOW }).run();

		for (const username of ['', ' ', 'null', 'NULL', 'undefined', 'ghost', ghost.id, '%', '0']) {
			expect(await signIn(db, username, PASSWORD), username).toEqual(WRONG);
		}
		expect(db.select().from(users).get()?.username).toBeNull();
	});

	it('refuses a username after five wrong tries in ten minutes, wherever they came from', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');
		await account(db, 'Bob', 'bob.b');

		for (let i = 0; i < SIGN_IN_TRIES; i++) {
			// Every try from another address, and typed differently: it is the username that counts.
			expect(await signIn(db, i % 2 ? 'ANA.M' : ' ana.m', `wrong guess ${i}`, NOW + i)).toEqual(
				WRONG
			);
		}
		scryptCalls.count = 0;

		// The right password too, or the limit would only hide the answers. Nothing is hashed.
		expect(await outcome(signIn(db, 'ana.m', PASSWORD, NOW + 10))).toBe(`refused: ${WAIT_TEN}`);
		expect(await outcome(signIn(db, 'Ana.M', 'a guess', NOW + SIGN_IN_WINDOW_MS - 1))).toBe(
			`refused: ${WAIT_TEN}`
		);
		expect(scryptCalls.count).toBe(0);

		// Another username is not affected; this one works again ten minutes after its first wrong try.
		expect((await signIn(db, 'bob.b', PASSWORD, NOW + 10)).ok).toBe(true);
		expect((await signIn(db, 'ana.m', PASSWORD, NOW + SIGN_IN_WINDOW_MS)).ok).toBe(true);
	});

	it('limits a username nobody has in exactly the same way', async () => {
		const db = createTestDb();

		for (let i = 0; i < SIGN_IN_TRIES; i++) {
			expect(await signIn(db, 'nobody.here', `guess ${i}`, NOW + i)).toEqual(WRONG);
		}
		scryptCalls.count = 0;

		expect(await outcome(signIn(db, 'nobody.here', 'guess', NOW + 10))).toBe(
			`refused: ${WAIT_TEN}`
		);
		expect(scryptCalls.count).toBe(0);
	});

	it('refuses a username for the rest of the day after thirty wrong tries, and says so', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');

		// Five every ten minutes, which the ten-minute limit allows, for an hour.
		for (let i = 0; i < SIGN_IN_DAILY_TRIES; i++) {
			const at = NOW + Math.floor(i / SIGN_IN_TRIES) * SIGN_IN_WINDOW_MS;
			expect(await signIn(db, 'ana.m', `wrong guess ${i}`, at)).toEqual(WRONG);
		}
		scryptCalls.count = 0;
		const anHourOn = NOW + (SIGN_IN_DAILY_TRIES / SIGN_IN_TRIES) * SIGN_IN_WINDOW_MS;

		// Waiting ten minutes no longer helps, so the message must not say it does.
		expect(await outcome(signIn(db, 'ana.m', PASSWORD, anHourOn))).toBe(`refused: ${WAIT_A_DAY}`);
		expect(await outcome(signIn(db, 'ana.m', PASSWORD, NOW + SIGN_IN_DAILY_WINDOW_MS - 1))).toBe(
			`refused: ${WAIT_A_DAY}`
		);
		expect(scryptCalls.count).toBe(0);
		expect((await signIn(db, 'ana.m', PASSWORD, NOW + SIGN_IN_DAILY_WINDOW_MS)).ok).toBe(true);
	});

	it('refuses an address after twenty wrong tries in ten minutes, whatever the usernames', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');
		const from = '203.0.113.7';

		for (let i = 0; i < SIGN_IN_ADDRESS_TRIES; i++) {
			// A different username each time: no username's own limit is reached.
			expect(await signIn(db, `guessed.name.${i}`, 'a guess', NOW + i, from)).toEqual(WRONG);
		}
		scryptCalls.count = 0;

		expect(await outcome(signIn(db, 'ana.m', PASSWORD, NOW + 30, from))).toBe(
			`refused: ${WAIT_ADDRESS}`
		);
		expect(scryptCalls.count).toBe(0);
		// Ana signs in from anywhere else, and from there again once ten minutes have passed.
		expect((await signIn(db, 'ana.m', PASSWORD, NOW + 30, '203.0.113.8')).ok).toBe(true);
		expect((await signIn(db, 'ana.m', PASSWORD, NOW + SIGN_IN_ADDRESS_WINDOW_MS, from)).ok).toBe(
			true
		);
	});

	it('counts text that cannot be a username against the address only', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');
		const from = '203.0.113.9';

		for (let i = 0; i < SIGN_IN_ADDRESS_TRIES; i++) {
			expect(await signIn(db, 'not a username', 'a guess', NOW + i, from)).toEqual(WRONG);
		}

		expect(await outcome(signIn(db, 'not a username', 'a guess', NOW + 30, from))).toBe(
			`refused: ${WAIT_ADDRESS}`
		);
		// From elsewhere the same text is still just wrong: it never became a limit of its own.
		expect(await signIn(db, 'not a username', 'a guess', NOW + 30, '203.0.113.10')).toEqual(WRONG);
	});

	it('does not limit the address "unknown", which everybody shares when the proxy sends none', async () => {
		const db = createTestDb();
		expect(UNKNOWN_ADDRESS).toBe('unknown');
		await account(db, 'Ana', 'ana.m');

		for (let i = 0; i < SIGN_IN_ADDRESS_TRIES + 5; i++) {
			expect(await signIn(db, `guessed.name.${i}`, 'a guess', NOW + i, UNKNOWN_ADDRESS)).toEqual(
				WRONG
			);
			expect(await signIn(db, 'not a username', 'a guess', NOW + i, UNKNOWN_ADDRESS)).toEqual(
				WRONG
			);
		}

		// Nobody is locked out by somebody else's guessing...
		expect((await signIn(db, 'ana.m', PASSWORD, NOW + 60, UNKNOWN_ADDRESS)).ok).toBe(true);
		// ...but each username still has its own limit there.
		for (let i = 0; i < SIGN_IN_TRIES; i++) {
			await signIn(db, 'ana.m', `wrong guess ${i}`, NOW + 70 + i, UNKNOWN_ADDRESS);
		}
		expect(await outcome(signIn(db, 'ana.m', PASSWORD, NOW + 90, UNKNOWN_ADDRESS))).toBe(
			`refused: ${WAIT_TEN}`
		);
	});

	it('counts only wrong tries, and a right one clears nothing', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');
		const from = '203.0.113.11';

		for (let i = 0; i < SIGN_IN_ADDRESS_TRIES + SIGN_IN_TRIES; i++) {
			expect((await signIn(db, 'ana.m', PASSWORD, NOW + i, from)).ok).toBe(true);
		}
		for (let i = 0; i < SIGN_IN_TRIES - 1; i++) {
			expect(await signIn(db, 'ana.m', 'a wrong guess', NOW + 100 + i, from)).toEqual(WRONG);
		}
		expect((await signIn(db, 'ana.m', PASSWORD, NOW + 200, from)).ok).toBe(true);
		// The fifth wrong try: the four before it were not forgotten by the success in between.
		expect(await signIn(db, 'ana.m', 'a wrong guess', NOW + 201, from)).toEqual(WRONG);

		expect(await outcome(signIn(db, 'ana.m', PASSWORD, NOW + 202, from))).toBe(
			`refused: ${WAIT_TEN}`
		);
	});

	it('is refused, counting nothing, while the server is hashing as much as it will', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const occupying = Array.from({ length: HASHES_AT_ONCE + HASHES_WAITING }, () =>
			withHashSlot(() => held)
		);

		for (let i = 0; i < SIGN_IN_TRIES + 1; i++) {
			expect(await outcome(signIn(db, 'ana.m', 'a wrong guess'))).toBe(`refused: ${BUSY}`);
		}
		expect(scryptCalls.count).toBe(0);
		release();
		await Promise.all(occupying);

		// None of those was counted as a wrong try.
		expect((await signIn(db, 'ana.m', PASSWORD)).ok).toBe(true);
	});

	it('stops hashing for a username whose limit is reached while tries for it wait their turn', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');

		// All eight arrive before any has been counted: two hash, six wait.
		const results = await Promise.all(
			Array.from({ length: 8 }, (_, i) => outcome(signIn(db, 'ana.m', `wrong guess ${i}`)))
		);

		// At most one beyond the limit is hashed (the one that started while the fifth was running).
		expect(scryptCalls.count).toBeLessThanOrEqual(SIGN_IN_TRIES + 1);
		expect(results.filter((result) => result.startsWith('wrong'))).toHaveLength(scryptCalls.count);
		expect(results.filter((result) => result === `refused: ${WAIT_TEN}`)).toHaveLength(
			8 - scryptCalls.count
		);
	});

	it('replaces a hash made at another cost when its owner signs in, and only then', async () => {
		const db = createTestDb();
		const ana = await account(db, 'Ana', 'ana.m', PASSWORD, { N: 2 ** 15, r: 8, p: 1 });
		const old = storedHash(db, ana.id);

		// A wrong password proves nothing: the hash stays.
		expect(await signIn(db, 'ana.m', 'not the password', NOW + 1)).toEqual(WRONG);
		expect(storedHash(db, ana.id)).toBe(old);
		scryptCalls.count = 0;

		expect((await signIn(db, 'ana.m', PASSWORD, NOW + 2)).ok).toBe(true);

		// One hash to verify at the old cost, one to make the new.
		expect(scryptCalls.count).toBe(2);
		const fresh = db.select().from(passwords).where(eq(passwords.userId, ana.id)).get()!;
		expect(fresh.hash).toMatch(/^scrypt\$16384\$8\$1\$/);
		expect(fresh.hash).not.toBe(old);
		expect(fresh.updatedAt).toBe(NOW + 2);
		// The same password still signs in, now with a single hash and no further change.
		scryptCalls.count = 0;
		expect((await signIn(db, 'ana.m', PASSWORD, NOW + 3)).ok).toBe(true);
		expect(scryptCalls.count).toBe(1);
		expect(storedHash(db, ana.id)).toBe(fresh.hash);
	});

	it('answers "wrong" when the password was changed while the typed one was being checked', async () => {
		const db = createTestDb();
		const ana = await account(db, 'Ana', 'ana.m');
		const changedTo = await hashAtCost('changed meanwhile', CURRENT_COST);

		const pending = signIn(db, 'ana.m', PASSWORD);
		// Lands while `pending` is hashing: what was typed is now the old password.
		db.update(passwords).set({ hash: changedTo }).where(eq(passwords.userId, ana.id)).run();

		expect(await pending).toEqual(WRONG);
		expect(storedHash(db, ana.id)).toBe(changedTo);
	});

	it('answers "wrong" when the person was deleted while their password was being checked', async () => {
		const db = createTestDb();
		const ana = await account(db, 'Ana', 'ana.m');

		const pending = signIn(db, 'ana.m', PASSWORD);
		db.delete(users).where(eq(users.id, ana.id)).run();

		expect(await pending).toEqual(WRONG);
	});

	it('never gives back what was typed as the password', async () => {
		const db = createTestDb();
		await account(db, 'Ana', 'ana.m');
		const typed = 'typed-secret-9f3a';

		const results = [
			await signIn(db, 'ana.m', typed),
			await signIn(db, 'nobody.here', typed),
			await signIn(db, 'not a username', typed)
		];

		expect(JSON.stringify(results)).not.toContain(typed);
	});
});
