// Test helpers for the account rules, shared by their specs. Not for application code.
//
// Nothing here imports `node:crypto` at the top: `countingCrypto` is what the specs build their
// mock of that module from, so this file must load before the mock exists.

import { vi } from 'vitest';

type Crypto = typeof import('node:crypto');

/**
 * About half a megabyte (the most one request body may hold) of the character that grows most
 * when normalised: each becomes 18. Text like this must be refused by its length as typed.
 */
export const FLOOD = '\ufdfa'.repeat(170_000);

/**
 * Runs `work` and returns the length of the longest string that was normalised while it ran
 * (0 if none was): what tells "refused by its typed length" from "normalised, then refused".
 */
export async function longestNormalised(work: () => unknown): Promise<number> {
	const normalize = vi.spyOn(String.prototype, 'normalize');
	try {
		await work();
		return Math.max(0, ...normalize.mock.contexts.map((text) => String(text).length));
	} finally {
		normalize.mockRestore();
	}
}

/**
 * Every `scrypt` call the code under test has made since the last `reset()`: how many, and the
 * cost (`N`) each one asked for. A spec that wants them mocks `node:crypto` like this:
 *
 *   vi.mock('node:crypto', async (original) => {
 *     const { countingCrypto } = await import('#lib/server/accounts/fixtures.ts');
 *     return countingCrypto(await original<typeof import('node:crypto')>());
 *   });
 */
export const scryptCalls = {
	count: 0,
	costs: [] as (number | undefined)[],
	reset(): void {
		this.count = 0;
		this.costs = [];
	}
};

/** The real `node:crypto`, with every `scrypt` call noted in `scryptCalls` on its way through. */
export function countingCrypto(actual: Crypto): Crypto {
	const counted = ((...args: Parameters<Crypto['scrypt']>) => {
		scryptCalls.count += 1;
		scryptCalls.costs.push(args[3].N);
		return actual.scrypt(...args);
	}) as Crypto['scrypt'];
	return { ...actual, scrypt: counted };
}

/**
 * A stored hash of `password` at a cost of the caller's choosing, in the format `hash.ts` writes:
 * for a hash made at an older cost, or at one this server refuses to work on.
 */
export async function hashAtCost(
	password: string,
	cost: { N: number; r: number; p: number }
): Promise<string> {
	const { randomBytes, scrypt } = await import('node:crypto');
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
