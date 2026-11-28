// The bot check on the sign-up page: a small proof of work (ALTCHA), made and checked on this
// server only. The page's widget asks `/join/challenge` for a challenge, works out its answer in
// the browser (about a second on a phone) and posts it with the form as the field `altcha`.
//
// A challenge is signed with keys made from `ALTCHA_HMAC_KEY`, so nothing about it is stored
// until it is answered: answering it is the costly part, and a solved one is kept, by its nonce,
// until it expires, so that it is accepted once only. Everything here is in this process's
// memory, as the rate limits are: a restart forgets which proofs were used, and one made before
// it could be used once more before it expires.
//
// What it is worth: a script that only posts forms gets nowhere, and every try costs the one who
// makes it some work. A bot written against ALTCHA solves it quickly; the sign-up limits stay
// the real ceiling (see `signUp`).

import { createHmac, randomInt } from 'node:crypto';
import { createChallenge, verifySolution, type Challenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/sha';
import {
	PROOF_WORK_MAX,
	PROOF_WORK_MIN,
	USED_PROOFS_MAX
} from '#lib/server/accounts/sign-up-proof-params.ts';
import { err, ok, type Result } from '#lib/server/result.ts';

/** The form field the widget writes its answer to. */
export const PROOF_FIELD = 'altcha';
/** How long a challenge can be answered and its answer posted. */
export const PROOF_LIFETIME_MS = 10 * 60 * 1000;
/** Longer than any answer the widget posts (about 600 characters): not even decoded. */
export const PROOF_MAX_TYPED = 4096;
/** A shorter `ALTCHA_HMAC_KEY` is treated as none (`openssl rand -base64 48` gives 64). */
export const PROOF_KEY_MIN_LENGTH = 32;

export const PROOF_REFUSAL = "Couldn't check this browser. Try again.";

const PURPOSE = 'sign-up';

/** Answered challenges by nonce, with when they expire (epoch ms). */
const used = new Map<string, number>();
let shortKeyLogged = false;

/**
 * The key to sign challenges with, or null when sign-up has none and must stay closed: unset, or
 * too short to be a secret (said once in the log, without the value).
 */
export function proofKey(configured: string | undefined): string | null {
	if (!configured) return null;
	if (configured.length >= PROOF_KEY_MIN_LENGTH) return configured;
	if (!shortKeyLogged) {
		shortKeyLogged = true;
		console.error(
			`ALTCHA_HMAC_KEY is shorter than ${PROOF_KEY_MIN_LENGTH} characters, so sign-up stays closed`
		);
	}
	return null;
}

/** Two keys from one: one signs the challenge, the other the answer it expects. */
function keysFrom(hmacKey: string) {
	const derived = (label: string) => createHmac('sha256', hmacKey).update(label).digest('hex');
	return {
		hmacSignatureSecret: derived('altcha-challenge'),
		hmacKeySignatureSecret: derived('altcha-answer')
	};
}

/**
 * A new challenge for the sign-up form, signed with `hmacKey`, expiring `PROOF_LIFETIME_MS` after
 * `now`. Cheap to make (one SHA-256 and two HMACs) and nothing is stored, so anyone may ask.
 */
export function createSignUpChallenge(hmacKey: string, now: number): Promise<Challenge> {
	return createChallenge({
		algorithm: 'SHA-256',
		cost: 1,
		counter: randomInt(PROOF_WORK_MIN, PROOF_WORK_MAX + 1),
		deriveKey,
		expiresAt: Math.floor((now + PROOF_LIFETIME_MS) / 1000),
		data: { purpose: PURPOSE },
		...keysFrom(hmacKey)
	});
}

type Decoded = {
	challenge: Challenge & { parameters: { nonce: string; expiresAt: number } };
	solution: { counter: number; derivedKey: string };
};

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** The widget's answer (base64 of JSON), when it has the shape of an answer to our challenge. */
function decode(payload: string): Decoded | null {
	if (payload.length > PROOF_MAX_TYPED || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return null;
	let data: unknown;
	try {
		data = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
	} catch {
		return null;
	}
	// The widget's test mode posts `{ challenge: null, solution: null, test: true }`.
	if (!isObject(data) || 'test' in data) return null;
	const { challenge, solution } = data;
	if (!isObject(challenge) || !isObject(solution) || !isObject(challenge.parameters)) return null;
	const { parameters } = challenge;
	if (typeof challenge.signature !== 'string') return null;
	if (typeof parameters.nonce !== 'string' || typeof parameters.expiresAt !== 'number') return null;
	if (!isObject(parameters.data) || parameters.data.purpose !== PURPOSE) return null;
	if (typeof solution.counter !== 'number' || typeof solution.derivedKey !== 'string') return null;
	return data as Decoded;
}

/** Forgets answers whose challenge has expired: they are refused as expired anyway. */
function sweep(now: number): void {
	for (const [nonce, expiresAt] of used) {
		if (expiresAt <= now) used.delete(nonce);
	}
}

/**
 * Whether `payload` (the posted `altcha` field) answers a challenge this server made with
 * `hmacKey` for sign-up, unexpired at `now`, and was not accepted before. Accepting it uses it
 * up. Refused (`proof`, `PROOF_REFUSAL`) for anything else: no field (no scripts, or posted
 * before they loaded), another shape, the widget's test answer, a wrong or forged answer, an
 * expired or reused one, or too many answers held to remember one more.
 */
export async function checkSignUpProof(
	payload: string,
	hmacKey: string,
	now: number
): Promise<Result<void, 'proof'>> {
	const refused = err('proof', PROOF_REFUSAL);
	const decoded = decode(payload);
	if (!decoded) return refused;
	const expiresAt = decoded.challenge.parameters.expiresAt * 1000;
	if (expiresAt <= now) return refused;

	let verified: boolean;
	try {
		({ verified } = await verifySolution({
			challenge: decoded.challenge,
			solution: decoded.solution,
			deriveKey,
			...keysFrom(hmacKey)
		}));
	} catch {
		// Malformed beyond what `decode` looks at (a nonce that is not hex, …): not an answer.
		return refused;
	}
	if (!verified) return refused;

	// From here to the end nothing is awaited, so two posts of one answer cannot both pass.
	const { nonce } = decoded.challenge.parameters;
	if (used.size >= USED_PROOFS_MAX) sweep(now);
	if (used.has(nonce) || used.size >= USED_PROOFS_MAX) return refused;
	used.set(nonce, expiresAt);
	return ok(undefined);
}

/** Forgets every used answer and the short-key log. For tests. */
export function resetSignUpProofs(): void {
	used.clear();
	shortKeyLogged = false;
}
