import { err, ok, type Result } from '#lib/server/result.ts';

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;

export type UsernameErrorCode =
	| 'username_empty'
	| 'username_length'
	| 'username_start'
	| 'username_characters'
	| 'username_mixed_scripts'
	| 'username_taken';

/** Letters and digits of any script, then also combining marks, dot, underscore and dash. */
const SHAPE = /^[\p{L}\p{Nd}][\p{L}\p{M}\p{Nd}._-]*$/u;
const STARTS_RIGHT = /^[\p{L}\p{Nd}]/u;
const LATIN = /\p{Script=Latin}/u;
/** A character with a script of its own that is not Latin. Digits 0–9, dot and dash have none. */
const ANOTHER_SCRIPT = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
/** Never anybody's: a friend must not be able to pose as the app. */
const RESERVED = new Set(['admin', 'support', 'catchup']);

/**
 * The one form a username is stored, looked up and rate-limited in: compatibility forms folded
 * (full-width letters, ligatures), lower case, and no spaces around it. Joining, choosing a
 * username, signing in and the reset-link script all go through this (the script has its own
 * copy of this line, see `scripts/reset-link.mjs`).
 */
export function normaliseUsername(typed: string): string {
	return typed.normalize('NFKC').toLowerCase().normalize('NFKC').trim();
}

export function usernameTaken() {
	return err('username_taken', 'That one is taken. Pick another');
}

function shapeError(username: string): Result<never, UsernameErrorCode> | null {
	if (username === '') return err('username_empty', 'Pick a username');
	if (!STARTS_RIGHT.test(username)) {
		return err('username_start', 'Start with a letter or a number');
	}
	if (!SHAPE.test(username)) {
		return err('username_characters', 'No spaces or @: letters, numbers, dot, dash');
	}
	const length = [...username].length;
	if (length < USERNAME_MIN || length > USERNAME_MAX) {
		return err('username_length', `Usernames are ${USERNAME_MIN} to ${USERNAME_MAX} characters`);
	}
	// A Cyrillic "а" typed by accident into a Latin name looks the same and would never be typed
	// again: the person would have locked themselves out.
	if (LATIN.test(username) && ANOTHER_SCRIPT.test(username)) {
		return err('username_mixed_scripts', "Use one alphabet: don't mix Latin letters with another");
	}
	return null;
}

/**
 * Whether an already normalised username is one somebody could have. For signing in: anything
 * else cannot belong to anyone, so it is neither looked up nor used as a rate-limit key.
 */
export function isUsernameShaped(username: string): boolean {
	return shapeError(username) === null;
}

/**
 * What was typed as the username to store, or why it cannot be one. Looks at the text only: that
 * nobody else has it is decided by the database (`users_username_unique`).
 */
export function checkUsername(typed: string): Result<string, UsernameErrorCode> {
	const username = normaliseUsername(typed);
	const refused = shapeError(username);
	if (refused) return refused;
	if (RESERVED.has(username)) return usernameTaken();
	return ok(username);
}
