// Test helpers for the account rules, shared by their specs. Not for application code.

import { randomBytes, scrypt } from 'node:crypto';

/**
 * A stored hash of `password` at a cost of the caller's choosing, in the format `hash.ts` writes:
 * for a hash made at an older cost, or at one this server refuses to work on.
 */
export function hashAtCost(
	password: string,
	cost: { N: number; r: number; p: number }
): Promise<string> {
	const salt = randomBytes(16);
	return new Promise((resolve, reject) => {
		scrypt(password, salt, 32, { ...cost, maxmem: 256 * cost.N * cost.r }, (error, key) => {
			if (error) reject(error);
			else {
				resolve(
					[
						'scrypt',
						cost.N,
						cost.r,
						cost.p,
						salt.toString('base64url'),
						key.toString('base64url')
					].join('$')
				);
			}
		});
	});
}
