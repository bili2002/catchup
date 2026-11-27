import { ACCENT_COOKIE, accentFromCookie } from '#lib/accent.ts';
import {
	MANIFEST_CODE_COOKIE,
	MANIFEST_CODE_COOKIE_MAX_AGE_S,
	manifestCodeFor
} from '#lib/server/auth/manifest-code.ts';
import { getDb } from '#lib/server/db/index.ts';
import { needsManifestCode } from '#lib/platform.ts';
import type { LayoutServerLoad } from './$types';

/**
 * The sign-in code for this page's manifest address (see `manifest-code.ts`), or null.
 *
 * Only for a signed-in person on an iPhone or iPad (and Safari on a Mac, which an iPad passes
 * for): there a page added to the Home Screen starts with storage of its own, signed out.
 * Everywhere else, Chrome, Edge and Firefox on a Mac included, an installed app shares the
 * browser's cookies: a code would do nothing but sit unused in the app's start address.
 */
function manifestCode({
	locals,
	cookies,
	request
}: Parameters<LayoutServerLoad>[0]): string | null {
	const held = cookies.get(MANIFEST_CODE_COOKIE);
	if (!locals.user || !locals.sessionId) {
		// Signed out: whatever the cookie held died with the session.
		if (held !== undefined) cookies.delete(MANIFEST_CODE_COOKIE, { path: '/' });
		return null;
	}
	if (!needsManifestCode(request.headers.get('user-agent'))) return null;

	const { code, minted } = manifestCodeFor(
		getDb(),
		{ userId: locals.user.id, sessionId: locals.sessionId, held },
		Date.now()
	);
	if (minted && code) {
		// HttpOnly, SameSite=Lax and Secure come from SvelteKit's defaults.
		cookies.set(MANIFEST_CODE_COOKIE, code, { path: '/', maxAge: MANIFEST_CODE_COOKIE_MAX_AGE_S });
	}
	return code;
}

/**
 * Available to every page as `data.user`, `data.tz`, `data.accent` and `data.manifestCode`. Never
 * contact details or tokens other than that code, which goes nowhere but the manifest link.
 *
 * `accent` is the colour picked on this device, signed in or not: the id of one of the presets,
 * never what the cookie itself holds. It is the same on every page, whatever the page shows.
 */
export const load: LayoutServerLoad = (event) => ({
	user: event.locals.user
		? { id: event.locals.user.id, displayName: event.locals.user.displayName }
		: null,
	tz: event.locals.tz,
	accent: accentFromCookie(event.cookies.get(ACCENT_COOKIE)),
	manifestCode: manifestCode(event)
});
