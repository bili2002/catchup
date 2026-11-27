import type { Cookies } from '@sveltejs/kit';
import { setSessionCookie } from '#lib/server/auth/cookie.ts';
import { createSession, revokeSession } from '#lib/server/auth/sessions.ts';
import type { Db } from '#lib/server/db/open.ts';
import type { User } from '#lib/server/db/schema.ts';

/**
 * Makes this browser `user`'s, after a sign-in link or a typed code has been used up for them.
 * `current` is who the browser is now: pass `event.locals`.
 *
 * - Already signed in as that person: nothing changes. Their session stays, and with it the
 *   notifications tied to it.
 * - Signed in as somebody else: that session is revoked (it must not go on working in a browser
 *   that now belongs to another person), then a new one is started and put in the cookie.
 * - Signed out: a new session is started and put in the cookie.
 *
 * The only place a session is started for somebody who did not just join.
 */
export function signInAs(
	db: Db,
	cookies: Cookies,
	current: { user: { id: string } | null; sessionId: string | null },
	user: User,
	now: number
): void {
	if (current.user?.id === user.id) return;
	if (current.sessionId) revokeSession(db, current.sessionId, now);
	setSessionCookie(cookies, createSession(db, user.id, now));
}
