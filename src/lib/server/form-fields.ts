// Reading what a form posted, for the routes.

import { USERNAME_MAX_TYPED } from '#lib/server/accounts/index.ts';

/** A posted field as text: `''` when it is missing or is a file. */
export function text(form: FormData, name: string): string {
	const value = form.get(name);
	return typeof value === 'string' ? value : '';
}

/**
 * The username somebody typed, to put back in its field after a refusal. Text too long to be
 * looked at as a username (`USERNAME_MAX_TYPED`) is not sent back: it may be half a megabyte.
 */
export function usernameAsTyped(typed: string): string {
	return typed.length > USERNAME_MAX_TYPED ? '' : typed;
}

/** A field of a form that asks for a name, a username or a password. */
export type CredentialField = 'name' | 'username' | 'password';

/**
 * Which field a refusal from the account rules is about, by its code (`name_too_long`,
 * `username_taken`, `password_too_short`, …): the reason is shown under that field and focus
 * goes to it. `null` for a refusal that is about no one field (a dead link, a busy server).
 */
export function fieldAtFault(code: string): CredentialField | null {
	for (const field of ['name', 'username', 'password'] as const) {
		if (code.startsWith(`${field}_`)) return field;
	}
	return null;
}

/**
 * What a refused join or sign-up gets back: the name and username as typed, the field the reason
 * is about (`null` when it is about none) and the reason. Never the password.
 *
 * And `next`: the page that shows a refusal is at the action's address, which has no `?next=`,
 * so the form would otherwise forget where it was going.
 */
export function joinRefusal(
	typed: { name: string; username: string; next: string },
	field: CredentialField | null,
	code: string,
	message: string
) {
	return {
		name: typed.name,
		username: usernameAsTyped(typed.username),
		next: typed.next,
		field,
		code,
		message
	};
}
