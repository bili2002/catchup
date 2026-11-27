// The sign-in code in the address of a signed-in page's web app manifest.
//
// A page added to an iPhone's Home Screen opens with storage of its own, signed out. Manifests are
// fetched without cookies, so the identity travels in the manifest's address instead:
// `/manifest.webmanifest?c=<code>` answers with `start_url: /device/<code>`, and the installed app's
// first launch lands on "Sign in as «Name»". The code is an ordinary one-time device link that
// remembers which session made it.

import { and, count, eq, isNotNull, isNull } from 'drizzle-orm';
import { createDeviceLink, usableLink } from '#lib/server/auth/device-links.ts';
import type { Db } from '#lib/server/db/open.ts';
import { deviceLinks, sessions } from '#lib/server/db/schema.ts';
import { hashToken } from '#lib/server/ids.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The HttpOnly cookie that keeps the code between page views: the database has only its hash. */
export const MANIFEST_CODE_COOKIE = 'catchup_install';
/** How long somebody has between "Add to Home Screen" and the app's first launch, at most. */
export const MANIFEST_CODE_TTL_MS = 7 * DAY_MS;
export const MANIFEST_CODE_COOKIE_MAX_AGE_S = MANIFEST_CODE_TTL_MS / 1000;
/** A code with less than this left is replaced, so a page always carries one good for 3 days. */
export const MANIFEST_CODE_KEEP_MS = 3 * DAY_MS;
/**
 * No session has more unused codes than this at once. Replacing a code every four days needs two;
 * the third is for a browser that lost the cookie. One that never keeps the cookie stops here.
 */
export const MANIFEST_CODE_MAX_LIVE = 3;

/** What `newToken()` makes: 43 base64url characters. A typed 8-character code never matches. */
const CODE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

function liveCodeOfSession(db: Db, sessionId: string, now: number) {
	return and(eq(deviceLinks.sessionId, sessionId), usableLink(db, now));
}

/**
 * The code for this session's manifest address, or null when there is none to give.
 *
 * - `held` (the cookie's value) is given again while it is this session's own unused code with at
 *   least 3 days left: nothing is written.
 * - Otherwise a new 7-day code is made and `minted` is true: the caller must put it in the cookie.
 *   That is the first page view, about every fourth day after it, the page view after a code was
 *   used, and a browser that lost the cookie.
 * - A session that already has 3 unused codes gets no more: `held` if it still works, else null.
 * - A session that is revoked (or unknown) gets none. The hook checked the session when the
 *   request came in, but another request may have signed it out since, and a code made after
 *   that would outlive the sign-out. The check and the insert are one synchronous step.
 */
export function manifestCodeFor(
	db: Db,
	input: { userId: string; sessionId: string; held: string | undefined },
	now: number
): { code: string | null; minted: boolean } {
	const { userId, sessionId } = input;
	const session = db
		.select({ id: sessions.id })
		.from(sessions)
		.where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)))
		.get();
	if (!session) return { code: null, minted: false };

	const held =
		input.held && CODE_SHAPE.test(input.held)
			? db
					.select({ expiresAt: deviceLinks.expiresAt })
					.from(deviceLinks)
					.where(
						and(
							eq(deviceLinks.tokenHash, hashToken(input.held)),
							liveCodeOfSession(db, sessionId, now)
						)
					)
					.get()
			: undefined;
	if (held && input.held && held.expiresAt - now >= MANIFEST_CODE_KEEP_MS) {
		return { code: input.held, minted: false };
	}

	const live = db
		.select({ n: count() })
		.from(deviceLinks)
		.where(liveCodeOfSession(db, sessionId, now))
		.get();
	if ((live?.n ?? 0) >= MANIFEST_CODE_MAX_LIVE) {
		return { code: held && input.held ? input.held : null, minted: false };
	}

	const code = createDeviceLink(db, userId, { ttlMs: MANIFEST_CODE_TTL_MS, sessionId }, now);
	return { code, minted: true };
}

/**
 * Whether `code` is an unused, unexpired code that a session still signed in made for its manifest
 * address. Only looks. Anything not shaped like such a code (a typed 8-character sign-in code above all) is
 * refused without the database being asked, so the manifest cannot be used to try short codes.
 */
export function isLiveManifestCode(db: Db, code: string, now: number): boolean {
	if (!CODE_SHAPE.test(code)) return false;
	const row = db
		.select({ id: deviceLinks.id })
		.from(deviceLinks)
		.where(
			and(
				eq(deviceLinks.tokenHash, hashToken(code)),
				isNotNull(deviceLinks.sessionId),
				usableLink(db, now)
			)
		)
		.get();
	return row !== undefined;
}
