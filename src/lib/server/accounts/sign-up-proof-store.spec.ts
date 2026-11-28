import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/sha';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	checkSignUpProof,
	createSignUpChallenge,
	PROOF_LIFETIME_MS,
	resetSignUpProofs
} from '#lib/server/accounts/sign-up-proof.ts';

// A store of three, and almost no work: what is tested is how used answers are held.
vi.mock('#lib/server/accounts/sign-up-proof-params.ts', () => ({
	PROOF_WORK_MIN: 1,
	PROOF_WORK_MAX: 50,
	USED_PROOFS_MAX: 3
}));

const KEY = 'a key for tests that is long enough to be one';

async function solved(now: number): Promise<string> {
	const challenge = await createSignUpChallenge(KEY, now);
	const solution = await solveChallenge({ challenge, deriveKey });
	return Buffer.from(JSON.stringify({ challenge, solution })).toString('base64');
}

beforeEach(() => resetSignUpProofs());

describe('checkSignUpProof, the used answers it holds', () => {
	it('refuses new answers while it holds as many unexpired ones as it may, and takes them again once those expire', async () => {
		const start = Date.now();
		for (let i = 0; i < 3; i++) {
			expect((await checkSignUpProof(await solved(start), KEY, start)).ok).toBe(true);
		}

		// Full of answers that are still valid: forgetting one would let it be used twice.
		const fourth = await solved(start);
		expect((await checkSignUpProof(fourth, KEY, start)).ok).toBe(false);

		// Once the first three have expired they are swept, and a new answer is taken.
		const later = start + PROOF_LIFETIME_MS + 1000;
		expect((await checkSignUpProof(await solved(later), KEY, later)).ok).toBe(true);
	});
});
