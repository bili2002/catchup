/**
 * Where to send someone after joining: `next` if it is a path on this site, otherwise `/`.
 *
 * A path here starts with exactly one `/`: `//host` and `/\host` are read by browsers as another
 * site. Control characters are refused as well, because browsers drop tabs and line breaks from
 * an address, which turns `/<tab>/host` into `//host`.
 */
export function safeNext(next: string | null | undefined): string {
	if (!next || !/^\/(?![/\\])/.test(next) || /\p{Cc}/u.test(next)) return '/';
	return next;
}
