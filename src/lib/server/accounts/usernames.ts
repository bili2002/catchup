import { err, ok, type Result } from '#lib/server/result.ts';

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;
/**
 * The most UTF-16 units of typed text that are looked at as a username at all. Twenty characters
 * never need more than 120 (measured over all of Unicode), and normalising is not free: half a
 * megabyte of it would hold up every other request.
 */
export const USERNAME_MAX_TYPED = 256;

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
/**
 * Never part of a username, although Unicode counts many of them as letters or marks, so the
 * shape alone lets them through:
 * - characters that are drawn as nothing: variation selectors (what an emoji keyboard adds to a
 *   letter), the combining grapheme joiner, Hangul fillers and the like. Two names that differ
 *   only by one would look the same for ever: a username is never changed.
 * - enclosing marks, which draw a circle, square or keycap around the character before them: no
 *   script writes names with them, and "1" in a keycap is an emoji in all but name.
 * Ordinary accents and vowel signs (the other two kinds of mark) stay.
 */
const NEVER = /[\p{Default_Ignorable_Code_Point}\p{Me}]/u;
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
 *
 * Give it only text of at most `USERNAME_MAX_TYPED` units; `checkUsername` and `verifySignIn`
 * look at the length first.
 */
export function normaliseUsername(typed: string): string {
	return typed.normalize('NFKC').toLowerCase().normalize('NFKC').trim();
}

export function usernameTaken() {
	return err('username_taken', 'That one is taken. Pick another');
}

function wrongCharacters() {
	return err('username_characters', 'No spaces or @: letters, numbers, dot, dash');
}

function wrongLength() {
	return err('username_length', `Usernames are ${USERNAME_MIN} to ${USERNAME_MAX} characters`);
}

function shapeError(username: string): Result<never, UsernameErrorCode> | null {
	if (username === '') return err('username_empty', 'Pick a username');
	if (NEVER.test(username)) return wrongCharacters();
	if (!STARTS_RIGHT.test(username)) {
		return err('username_start', 'Start with a letter or a number');
	}
	if (!SHAPE.test(username)) return wrongCharacters();
	const length = [...username].length;
	if (length < USERNAME_MIN || length > USERNAME_MAX) return wrongLength();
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
	// Before anything is normalised: see `USERNAME_MAX_TYPED`.
	if (typed.length > USERNAME_MAX_TYPED) return wrongLength();
	const username = normaliseUsername(typed);
	const refused = shapeError(username);
	if (refused) return refused;
	if (RESERVED.has(username)) return usernameTaken();
	return ok(username);
}
