import { err, ok, type Result } from '#lib/server/result.ts';

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;
/**
 * The most UTF-16 units of typed text that are looked at as a password at all. Two hundred
 * characters never need more than 1,200 (measured over all of Unicode), and normalising is not
 * free: half a megabyte of it would hold up every other request.
 */
export const PASSWORD_MAX_TYPED = 2048;

export type PasswordErrorCode = 'password_too_short' | 'password_too_long' | 'password_is_name';

/**
 * The form a password is hashed and verified in: compatibility forms folded, so the same keys
 * give the same password on every phone. Never trimmed, never case-folded: a space is a character.
 *
 * Give it only text of at most `PASSWORD_MAX_TYPED` units; `checkPassword` and `passwordToVerify`
 * look at the length first.
 */
export function normalisePassword(typed: string): string {
	return typed.normalize('NFKC');
}

/** Counts what a person sees as characters, so an emoji is one, not two. */
export function passwordLength(password: string): number {
	return [...password].length;
}

function fold(text: string): string {
	return text.normalize('NFKC').toLowerCase();
}

function tooLong() {
	return err('password_too_long', `${PASSWORD_MAX} characters or fewer`);
}

/**
 * What was typed where a password is asked for, as it would be compared with a stored one; null
 * for text that could not be anybody's password (nothing, or longer than a password can be), which
 * is wrong without a hash being spent on it.
 */
export function passwordToVerify(typed: string): string | null {
	if (typed.length > PASSWORD_MAX_TYPED) return null;
	const password = normalisePassword(typed);
	const length = passwordLength(password);
	return length === 0 || length > PASSWORD_MAX ? null : password;
}

/**
 * What was typed as the password to hash, or why it cannot be one: 8–200 characters, and not the
 * person's own username or name. No rules about which characters.
 */
export function checkPassword(
	typed: string,
	person: { username: string; displayName: string }
): Result<string, PasswordErrorCode> {
	// Before anything is normalised: see `PASSWORD_MAX_TYPED`.
	if (typed.length > PASSWORD_MAX_TYPED) return tooLong();
	const password = normalisePassword(typed);
	const length = passwordLength(password);
	if (length < PASSWORD_MIN) {
		return err('password_too_short', `${PASSWORD_MIN} characters or more`);
	}
	if (length > PASSWORD_MAX) return tooLong();
	const folded = fold(password);
	if (folded === fold(person.username) || folded === fold(person.displayName).trim()) {
		return err('password_is_name', "Don't use your name or username as the password");
	}
	return ok(password);
}
