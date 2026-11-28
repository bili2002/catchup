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
