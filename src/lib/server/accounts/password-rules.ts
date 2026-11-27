import { err, ok, type Result } from '#lib/server/result.ts';

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

export type PasswordErrorCode = 'password_too_short' | 'password_too_long' | 'password_is_name';

/**
 * The form a password is hashed and verified in: compatibility forms folded, so the same keys
 * give the same password on every phone. Never trimmed, never case-folded: a space is a character.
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

/**
 * What was typed as the password to hash, or why it cannot be one: 8–200 characters, and not the
 * person's own username or name. No rules about which characters.
 */
export function checkPassword(
	typed: string,
	person: { username: string; displayName: string }
): Result<string, PasswordErrorCode> {
	const password = normalisePassword(typed);
	const length = passwordLength(password);
	if (length < PASSWORD_MIN) {
		return err('password_too_short', `${PASSWORD_MIN} characters or more`);
	}
	if (length > PASSWORD_MAX) {
		return err('password_too_long', `${PASSWORD_MAX} characters or fewer`);
	}
	const folded = fold(password);
	if (folded === fold(person.username) || folded === fold(person.displayName).trim()) {
		return err('password_is_name', "Don't use your name or username as the password");
	}
	return ok(password);
}
