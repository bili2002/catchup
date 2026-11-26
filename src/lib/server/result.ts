/**
 * The shape every domain function uses for an expected failure ("typed error").
 * Unexpected failures (a broken database, a missing row a caller promised exists) still throw.
 */
export type Result<T, C extends string = string> =
	{ ok: true; value: T } | { ok: false; error: { code: C; message: string } };

export function ok<T>(value: T): { ok: true; value: T } {
	return { ok: true, value };
}

/** `message` is written for the person using the app and can be shown as is. */
export function err<C extends string>(
	code: C,
	message: string
): { ok: false; error: { code: C; message: string } } {
	return { ok: false, error: { code, message } };
}
