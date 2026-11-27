// Runs the real cost (about 0.4 s and 128 MiB a hash, more on a busy machine), so the tests here
// are few and have a long time limit. The specs of the account rules swap in a cheaper cost.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashAtCost, scryptCalls } from '#lib/server/accounts/fixtures.ts';
import { HASHES_AT_ONCE, HASHES_WAITING, withHashSlot } from '#lib/server/accounts/hash-gate.ts';
import { hashInSlot, hashPassword, verifyInSlot } from '#lib/server/accounts/hash.ts';
import { SCRYPT } from '#lib/server/accounts/scrypt-params.ts';
import { FIXTURE_PASSWORD, FIXTURE_PASSWORD_HASH, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { passwords } from '#lib/server/db/schema.ts';

vi.mock('node:crypto', async (original) => {
	const { countingCrypto } = await import('#lib/server/accounts/fixtures.ts');
	return countingCrypto(await original<typeof import('node:crypto')>());
});

const SLOW = { timeout: 60_000 };
const OLD_COST = { N: 2 ** 14, r: 8, p: 1 };

beforeEach(() => {
	scryptCalls.reset();
});

describe('the current cost', () => {
	it('is the one the change note records', () => {
		expect(SCRYPT).toEqual({ N: 131072, r: 8, p: 1 });
	});
});

describe('hashInSlot', SLOW, () => {
	it('writes scrypt$N$r$p$salt$hash with a 16-byte salt and a 32-byte key', async () => {
		const hash = await hashInSlot('a long enough password');

		expect(hash).toMatch(/^scrypt\$131072\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
		const [, , , , salt, key] = hash.split('$');
		expect(Buffer.from(salt, 'base64url')).toHaveLength(16);
		expect(Buffer.from(key, 'base64url')).toHaveLength(32);
		expect(hash).not.toContain('a long enough password');
	});

	it('salts: the same password hashes differently each time, and both verify', async () => {
		const [one, two] = await Promise.all([
			hashInSlot('same password'),
			hashInSlot('same password')
		]);

		expect(one).not.toBe(two);
		expect(await verifyInSlot(one, 'same password')).toEqual({ matches: true, outdated: false });
		expect(await verifyInSlot(two, 'same password')).toEqual({ matches: true, outdated: false });
	});
});

describe('verifyInSlot', SLOW, () => {
	it('tells the right password from a wrong one, with one hash each time', async () => {
		const stored = await hashInSlot('Correct Horse 1');
		scryptCalls.count = 0;

		expect(await verifyInSlot(stored, 'Correct Horse 1')).toEqual({
			matches: true,
			outdated: false
		});
		expect(scryptCalls.count).toBe(1);
		// Case and spaces are part of the password.
		expect((await verifyInSlot(stored, 'correct horse 1')).matches).toBe(false);
		expect((await verifyInSlot(stored, 'Correct Horse 1 ')).matches).toBe(false);
		expect(scryptCalls.count).toBe(3);
	});

	it('treats compatibility forms of the same characters as the same password', async () => {
		const stored = await hashInSlot('ｐａｓｓｗｏｒｄ cafe\u0301');

		expect((await verifyInSlot(stored, 'password café')).matches).toBe(true);
	});

	it('with nothing stored, spends one hash at the current cost and says no', async () => {
		expect(await verifyInSlot(null, 'whatever was typed')).toEqual({
			matches: false,
			outdated: false
		});
		// The cost, not only the count: a cheaper hash here would answer faster for a username
		// nobody has than for a real one, and so tell them apart.
		expect(scryptCalls.costs).toEqual([131072]);
		expect(scryptCalls.costs).toEqual([SCRYPT.N]);
	});

	it('hashes a new password at the current cost, and verifies an old hash at its own', async () => {
		const old = await hashAtCost('made long ago', OLD_COST);
		scryptCalls.reset();

		await verifyInSlot(old, 'made long ago');
		await hashInSlot('a new password');

		expect(scryptCalls.costs).toEqual([OLD_COST.N, SCRYPT.N]);
	});

	it('verifies a hash made at an older cost and says it is outdated', async () => {
		const stored = await hashAtCost('made long ago', OLD_COST);

		expect(await verifyInSlot(stored, 'made long ago')).toEqual({ matches: true, outdated: true });
		expect(await verifyInSlot(stored, 'made long agp')).toEqual({ matches: false, outdated: true });
	});

	it('accepts the whole range of costs it promises to: N from 2^14 to 2^18, p up to 3', async () => {
		const cheapest = await hashAtCost('edge of the range', { N: 2 ** 14, r: 8, p: 3 });
		const dearest = await hashAtCost('edge of the range', { N: 2 ** 18, r: 8, p: 1 });

		expect((await verifyInSlot(cheapest, 'edge of the range')).matches).toBe(true);
		expect((await verifyInSlot(dearest, 'edge of the range')).matches).toBe(true);
	});

	it('refuses, without hashing and without repeating it, a stored value outside what it accepts', async () => {
		const good = await hashAtCost('some password', OLD_COST);
		const [, , , , salt, key] = good.split('$');
		const withCost = (n: string, r: string, p: string) => ['scrypt', n, r, p, salt, key].join('$');
		const refused = [
			// A cost this server will not work on: too cheap, too dear, or not a power of two.
			withCost('8192', '8', '1'),
			withCost('524288', '8', '1'),
			withCost('1073741824', '8', '1'),
			withCost('100000', '8', '1'),
			withCost('16384', '4', '1'),
			withCost('16384', '16', '1'),
			withCost('16384', '8', '4'),
			withCost('16384', '8', '0'),
			// Numbers not written the one way this code writes them.
			withCost('016384', '8', '1'),
			withCost('16384.0', '8', '1'),
			withCost('1.6384e4', '8', '1'),
			withCost(' 16384', '8', '1'),
			withCost('-16384', '8', '1'),
			// Not this format at all.
			good.replace('scrypt', 'argon2'),
			`${good}$extra`,
			['scrypt', '16384', '8', '1', salt].join('$'),
			['scrypt', '16384', '8', '1', salt.slice(1), key].join('$'),
			['scrypt', '16384', '8', '1', salt, key.slice(1)].join('$'),
			['scrypt', '16384', '8', '1', salt.replace(/.$/, '+'), key].join('$'),
			'',
			'some password'
		];
		scryptCalls.count = 0;

		for (const stored of refused) {
			const failure = await verifyInSlot(stored, 'some password').then(
				() => null,
				(error: Error) => error
			);
			expect(failure?.message, stored).toBe('A stored password hash is malformed');
			expect(String(failure?.stack)).not.toContain(key);
		}
		expect(scryptCalls.count).toBe(0);
	});
});

describe('hashPassword', SLOW, () => {
	it('gives a hash that verifies', async () => {
		const hashed = await hashPassword('through the gate');

		expect(hashed.ok).toBe(true);
		if (!hashed.ok) return;
		expect((await verifyInSlot(hashed.value, 'through the gate')).matches).toBe(true);
	});

	it('is refused, with nothing hashed, while two hashes run and eight wait', async () => {
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const occupying = Array.from({ length: HASHES_AT_ONCE + HASHES_WAITING }, () =>
			withHashSlot(() => held)
		);

		expect(await hashPassword('one too many')).toEqual({
			ok: false,
			error: { code: 'refused', message: 'Catchup is busy right now. Try again in a moment.' }
		});
		expect(scryptCalls.count).toBe(0);

		release();
		await Promise.all(occupying);
		expect((await hashPassword('room again')).ok).toBe(true);
	});
});

describe('the fixture password', SLOW, () => {
	it('has a committed hash that is that password at the current cost', async () => {
		// If this fails after a change of cost, make the constant again: it would still verify in
		// the browser tests, but every seeded person's first sign-in would hash twice.
		expect(await verifyInSlot(FIXTURE_PASSWORD_HASH, FIXTURE_PASSWORD)).toEqual({
			matches: true,
			outdated: false
		});
		expect(FIXTURE_PASSWORD_HASH.split('$').slice(0, 4)).toEqual([
			'scrypt',
			String(SCRYPT.N),
			String(SCRYPT.r),
			String(SCRYPT.p)
		]);
	});

	it('is what insertUser stores, synchronously, for a person with a username', () => {
		const db = createTestDb();
		const ana = insertUser(db, {
			displayName: 'Ana',
			username: ' Ana.M ',
			password: FIXTURE_PASSWORD
		});
		const owner = insertUser(db, { displayName: 'Mira', isAdmin: true });

		expect(ana).toMatchObject({ username: 'ana.m', isAdmin: false });
		expect(owner).toMatchObject({ username: null, isAdmin: true });
		expect(db.select().from(passwords).all()).toEqual([
			expect.objectContaining({ userId: ana.id, hash: FIXTURE_PASSWORD_HASH })
		]);
	});

	it('is the only password insertUser takes, and only with a username', () => {
		const db = createTestDb();

		expect(() =>
			insertUser(db, { username: 'ana', password: 'another password' as typeof FIXTURE_PASSWORD })
		).toThrow(/only have FIXTURE_PASSWORD/);
		expect(() => insertUser(db, { password: FIXTURE_PASSWORD })).toThrow(/needs a username/);
		expect(() => insertUser(db, { username: 'a b' })).toThrow(/No spaces/);
		expect(db.select().from(passwords).all()).toEqual([]);
	});
});
