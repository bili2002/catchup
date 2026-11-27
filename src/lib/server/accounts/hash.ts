// Password hashes: scrypt from Node's own crypto, stored as `scrypt$N$r$p$salt$hash` (numbers in
// decimal, salt and hash in base64url).
//
// Nothing here logs, and no error made here carries a password or a hash. Only the asynchronous
// `scrypt` is used: the synchronous one would stop the whole server for the length of a hash.

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { busy, withHashSlot } from '#lib/server/accounts/hash-gate.ts';
import { normalisePassword } from '#lib/server/accounts/password-rules.ts';
import { SCRYPT } from '#lib/server/accounts/scrypt-params.ts';
import { ok, type Result } from '#lib/server/result.ts';

type Params = { N: number; r: number; p: number };

const KEY_BYTES = 32;
const SALT_BYTES = 16;
/** What a stored hash may ask of this server: a database must not be able to order a 4 GiB hash. */
const MIN_N = 2 ** 14;
const MAX_N = 2 ** 18;
const MAX_P = 3;

const INTEGER = /^[1-9]\d{0,6}$/;
const SALT_SHAPE = /^[A-Za-z0-9_-]{22}$/;
const KEY_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** Hashed in place of a stored salt when there is no hash to check against. */
const NOBODYS_SALT = randomBytes(SALT_BYTES);

function derive(password: string, salt: Buffer, params: Params): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		scrypt(
			normalisePassword(password),
			salt,
			KEY_BYTES,
			// scrypt needs a little over 128 * N * r bytes; Node's default limit stops at N = 2^14.
			{ ...params, maxmem: 256 * params.N * params.r },
			(error, key) => (error ? reject(error) : resolve(key))
		);
	});
}

function parse(stored: string): { params: Params; salt: Buffer; key: Buffer } | null {
	const parts = stored.split('$');
	if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
	const [, n, r, p, salt, key] = parts;
	if (!INTEGER.test(n) || !INTEGER.test(r) || !INTEGER.test(p)) return null;
	const params = { N: Number(n), r: Number(r), p: Number(p) };
	const powerOfTwo = (params.N & (params.N - 1)) === 0;
	if (!powerOfTwo || params.N < MIN_N || params.N > MAX_N) return null;
	if (params.r !== 8 || params.p > MAX_P) return null;
	if (!SALT_SHAPE.test(salt) || !KEY_SHAPE.test(key)) return null;
	return { params, salt: Buffer.from(salt, 'base64url'), key: Buffer.from(key, 'base64url') };
}

/**
 * A new hash of `password` at the current cost, with a fresh salt. Takes no slot of its own: call
 * it only inside `withHashSlot` (or use `hashPassword`).
 */
export async function hashInSlot(password: string): Promise<string> {
	const salt = randomBytes(SALT_BYTES);
	const key = await derive(password, salt, SCRYPT);
	return [
		'scrypt',
		SCRYPT.N,
		SCRYPT.r,
		SCRYPT.p,
		salt.toString('base64url'),
		key.toString('base64url')
	].join('$');
}

/**
 * Whether `password` is the one behind `stored`, and whether `stored` was made at another cost
 * than today's (`outdated`: hash it again). Always exactly one hash: with `stored` null (nobody
 * by that username, or no password set) a throwaway one of the same cost is made, so the answer
 * takes as long as a wrong password does. Takes no slot of its own: call it only inside
 * `withHashSlot`.
 *
 * Throws, naming no value, when `stored` is not a hash this code wrote or asks for a cost outside
 * what it accepts: the database is damaged, which is not a wrong password.
 */
export async function verifyInSlot(
	stored: string | null,
	password: string
): Promise<{ matches: boolean; outdated: boolean }> {
	if (stored === null) {
		await derive(password, NOBODYS_SALT, SCRYPT);
		return { matches: false, outdated: false };
	}
	const parsed = parse(stored);
	if (!parsed) throw new Error('A stored password hash is malformed');
	const { params, salt, key } = parsed;
	const derived = await derive(password, salt, params);
	return {
		matches: timingSafeEqual(derived, key),
		outdated: params.N !== SCRYPT.N || params.r !== SCRYPT.r || params.p !== SCRYPT.p
	};
}

/** A new hash of `password`, made in a slot of its own; `refused` when none could be had. */
export async function hashPassword(password: string): Promise<Result<string, 'refused'>> {
	const hashed = await withHashSlot(() => hashInSlot(password));
	return hashed.ran ? ok(hashed.value) : busy();
}
