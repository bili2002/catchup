/**
 * Where to send someone after they joined or signed in: `next` if it is a path on this site,
 * otherwise `/`.
 *
 * A path here starts with exactly one `/`: `//host` and `/\host` are read by browsers as another
 * site. Only printable ASCII is let through, with no spaces. That keeps out tabs and line breaks
 * (browsers drop them from an address, turning `/<tab>/host` into `//host`) and anything that
 * cannot go in a `Location` header as it is, which `redirect()` refuses with an error. Paths in
 * this app are ASCII; a caller with anything else must percent-encode it first.
 */
export function safeNext(next: string | null | undefined): string {
	if (!next || !/^\/(?![/\\])/.test(next) || /[^\x21-\x7e]/.test(next)) return '/';
	return next;
}
