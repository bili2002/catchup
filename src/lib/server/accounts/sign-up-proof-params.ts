// The sizes of the sign-up bot check (`sign-up-proof.ts`), apart so that tests can make them small.

/**
 * The answer is a number picked at random in this range, which the browser counts up to: each
 * step is one SHA-256, so the range sets the work (about a second on a phone at the top).
 */
export const PROOF_WORK_MIN = 5_000;
export const PROOF_WORK_MAX = 50_000;
/** Answers kept to refuse a second use. Past this many unexpired ones, new answers are refused. */
export const USED_PROOFS_MAX = 10_000;
