import { solveChallenge, type Challenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/sha';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	checkSignUpProof,
	createSignUpChallenge,
	PROOF_KEY_MIN_LENGTH,
	PROOF_LIFETIME_MS,
	PROOF_MAX_TYPED,
	PROOF_REFUSAL,
	proofKey,
	resetSignUpProofs
} from '#lib/server/accounts/sign-up-proof.ts';
import { PROOF_WORK_MAX, PROOF_WORK_MIN } from '#lib/server/accounts/sign-up-proof-params.ts';

vi.setConfig({ testTimeout: 30_000 });

const KEY = 'a key for tests that is long enough to be one';
const OTHER_KEY = 'another key for tests, also long enough to be one';
const refused = { ok: false, error: { code: 'proof', message: PROOF_REFUSAL } };
const accepted = { ok: true, value: undefined };

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');

/** What the widget posts after solving `challenge`. */
async function answer(challenge: Challenge): Promise<string> {
	const solution = await solveChallenge({ challenge, deriveKey });
	if (!solution) throw new Error('Could not solve the challenge');
	return encode({ challenge, solution });
}

async function solved(now = Date.now(), key = KEY) {
	const challenge = await createSignUpChallenge(key, now);
	return { challenge, payload: await answer(challenge) };
}

beforeEach(() => resetSignUpProofs());
afterEach(() => vi.restoreAllMocks());

describe('createSignUpChallenge', () => {
	it('signs a SHA-256 challenge for sign-up that expires after the lifetime', async () => {
		const now = Date.now();
		const { parameters, signature } = await createSignUpChallenge(KEY, now);

		expect(parameters.algorithm).toBe('SHA-256');
		expect(parameters.data).toEqual({ purpose: 'sign-up' });
		expect(parameters.expiresAt).toBe(Math.floor((now + PROOF_LIFETIME_MS) / 1000));
		expect(parameters.keySignature).toMatch(/^[0-9a-f]{64}$/);
		expect(signature).toMatch(/^[0-9a-f]{64}$/);
		// The key itself is nowhere in what the browser gets.
		expect(JSON.stringify({ parameters, signature })).not.toContain(KEY);
	});

	it('asks for an amount of work in the range', async () => {
		const challenge = await createSignUpChallenge(KEY, Date.now());
		const solution = await solveChallenge({ challenge, deriveKey });

		expect(solution?.counter).toBeGreaterThanOrEqual(PROOF_WORK_MIN);
		expect(solution?.counter).toBeLessThanOrEqual(PROOF_WORK_MAX);
	});
});

describe('checkSignUpProof', () => {
	it('accepts an answer to its own challenge once, and refuses it the second time', async () => {
		const { payload } = await solved();

		expect(await checkSignUpProof(payload, KEY, Date.now())).toEqual(accepted);
		expect(await checkSignUpProof(payload, KEY, Date.now())).toEqual(refused);
	});

	it('lets one of two posts of the same answer through when they arrive together', async () => {
		const { payload } = await solved();

		const results = await Promise.all(
			Array.from({ length: 5 }, () => checkSignUpProof(payload, KEY, Date.now()))
		);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
	});

	it('refuses an answer once its challenge has expired', async () => {
		const now = Date.now();
		const { payload } = await solved(now);

		expect(await checkSignUpProof(payload, KEY, now + PROOF_LIFETIME_MS + 1000)).toEqual(refused);
		// And the refusal used nothing up: in time, it is accepted.
		expect(await checkSignUpProof(payload, KEY, now)).toEqual(accepted);
	});

	it('refuses an answer to a challenge signed with another key', async () => {
		const { payload } = await solved(Date.now(), OTHER_KEY);

		expect(await checkSignUpProof(payload, KEY, Date.now())).toEqual(refused);
	});

	it('refuses a wrong answer, and a challenge changed after it was signed', async () => {
		const { challenge } = await solved();
		const solution = await solveChallenge({ challenge, deriveKey });
		if (!solution) throw new Error('Could not solve the challenge');

		const wrongKey = { ...solution, derivedKey: '00'.repeat(32) };
		expect(
			await checkSignUpProof(encode({ challenge, solution: wrongKey }), KEY, Date.now())
		).toEqual(refused);

		// A later expiry, a cheaper prefix, no key signature: the signature covers them all.
		for (const parameters of [
			{ ...challenge.parameters, expiresAt: challenge.parameters.expiresAt! + 3600 },
			{ ...challenge.parameters, keyPrefix: '0' },
			{ ...challenge.parameters, keySignature: undefined }
		]) {
			const changed = encode({ challenge: { ...challenge, parameters }, solution });
			expect(await checkSignUpProof(changed, KEY, Date.now())).toEqual(refused);
		}

		// Untouched, it still passes: the refusals above were for the changes.
		expect(await checkSignUpProof(encode({ challenge, solution }), KEY, Date.now())).toEqual(
			accepted
		);
	});

	it("refuses the widget's test answer, an unsigned challenge and one for another purpose", async () => {
		const { challenge } = await solved();
		const solution = await solveChallenge({ challenge, deriveKey });

		expect(
			await checkSignUpProof(
				encode({ challenge: null, solution: null, test: true }),
				KEY,
				Date.now()
			)
		).toEqual(refused);
		expect(
			await checkSignUpProof(encode({ challenge, solution, test: true }), KEY, Date.now())
		).toEqual(refused);
		expect(
			await checkSignUpProof(
				encode({ challenge: { parameters: challenge.parameters }, solution }),
				KEY,
				Date.now()
			)
		).toEqual(refused);
		const elsewhere = { ...challenge.parameters, data: { purpose: 'something-else' } };
		expect(
			await checkSignUpProof(
				encode({ challenge: { ...challenge, parameters: elsewhere }, solution }),
				KEY,
				Date.now()
			)
		).toEqual(refused);
	});

	it('refuses anything that is not an answer, without throwing', async () => {
		const { challenge } = await solved();
		for (const payload of [
			'',
			'not base64!',
			Buffer.from('not json').toString('base64'),
			encode(null),
			encode([1, 2]),
			encode('a string'),
			encode({ challenge: {}, solution: {} }),
			encode({
				challenge: { ...challenge, parameters: { ...challenge.parameters, nonce: 'zz' } },
				solution: { counter: 1, derivedKey: 'ab' }
			}),
			// The shape of a first-version ALTCHA answer.
			encode({ algorithm: 'SHA-256', challenge: 'ab', number: 1, salt: 'cd', signature: 'ef' }),
			'A'.repeat(PROOF_MAX_TYPED + 4)
		]) {
			expect(await checkSignUpProof(payload, KEY, Date.now()), payload.slice(0, 40)).toEqual(
				refused
			);
		}
	});
});

describe('proofKey', () => {
	it('gives the key when it is long enough, and null (said once) when it is short or unset', () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const short = 'x'.repeat(PROOF_KEY_MIN_LENGTH - 1);

		expect(proofKey(KEY)).toBe(KEY);
		expect(proofKey(undefined)).toBeNull();
		expect(proofKey('')).toBeNull();
		expect(log).not.toHaveBeenCalled();

		expect(proofKey(short)).toBeNull();
		expect(proofKey(short)).toBeNull();
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0][0])).not.toContain(short);
	});
});
