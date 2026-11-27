import { randomBytes } from 'node:crypto';
import { redirect } from '@sveltejs/kit';
import type { Handle, HandleServerError, ServerInit } from '@sveltejs/kit/hooks';
import { building } from '$app/env';
import {
	clearSessionCookie,
	getUserBySessionToken,
	isPublicRoute,
	SESSION_COOKIE,
	setSessionCookie,
	touchSession
} from '#lib/server/auth/index.ts';
import { cleanUp } from '#lib/server/db/cleanup.ts';
import { getDb } from '#lib/server/db/index.ts';
import { updateTimeZone } from '#lib/server/users/index.ts';
import { isValidTimeZone, resolveTimeZone, TZ_COOKIE } from '#lib/time.ts';

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

function runCleanup(): void {
	try {
		cleanUp(getDb(), Date.now());
	} catch (error) {
		console.error('Hourly cleanup failed:', error);
	}
}

/** Runs once when the server starts: opens the database and starts the hourly cleanup. */
export const init: ServerInit = () => {
	if (building) return;
	runCleanup();
	// unref: the timer alone must not keep the process alive.
	setInterval(runCleanup, CLEANUP_INTERVAL_MS).unref();
};

/**
 * A signed-in person's page is theirs alone (on an iPhone it even carries a sign-in code, in its
 * manifest address): a cache between the server and the browser must not keep it, and the browser
 * must ask before showing its own copy again. Pages that set their own `cache-control` keep it.
 */
function keepPageOutOfSharedCaches(response: Response): void {
	if (response.headers.has('cache-control')) return;
	if (!response.headers.get('content-type')?.startsWith('text/html')) return;
	response.headers.set('cache-control', 'private, no-cache');
}

export const handle: Handle = async ({ event, resolve }) => {
	const now = Date.now();
	const token = event.cookies.get(SESSION_COOKIE);
	const found = token ? getUserBySessionToken(getDb(), token) : null;
	const cookieTz = event.cookies.get(TZ_COOKIE);

	if (token && found) {
		// At most hourly: note the visit and push the cookie's one-year expiry forward.
		if (touchSession(getDb(), found.session.id, now)) setSessionCookie(event.cookies, token);
		if (cookieTz && cookieTz !== found.user.tz && isValidTimeZone(cookieTz)) {
			updateTimeZone(getDb(), found.user.id, cookieTz);
			found.user.tz = cookieTz;
		}
	} else if (token) {
		// Revoked or unknown: stop sending it.
		clearSessionCookie(event.cookies);
	}

	event.locals.user = found?.user ?? null;
	event.locals.sessionId = found?.session.id ?? null;
	event.locals.tz = resolveTimeZone(cookieTz, found?.user.tz);

	// Unknown paths (route.id === null) fall through to the not-found page.
	if (!found && event.route.id !== null && !isPublicRoute(event.route.id)) {
		redirect(303, '/welcome');
	}
	const response = await resolve(event);
	if (found) keepPageOutOfSharedCaches(response);
	return response;
};

/**
 * Decides what a person is told when a request fails. Expected failures (`error(...)` calls) and
 * SvelteKit's own (a 404, a refused form post) keep their status and message. Anything else is a
 * bug or an outage: its cause is logged here under a short reference, and the person sees a safe
 * message ending in that reference, so they can quote it and it can be found in the log. The
 * reference is in the message itself (not only in `page.error.ref`) because a failure inside
 * `handle` is shown by SvelteKit's plain fallback page, and a `fetch` gets it as JSON.
 */
export const handleError: HandleServerError = ({ kind, error, event }) => {
	if (kind !== 'unknown') return;
	const ref = randomBytes(3).toString('hex').toUpperCase();
	// The route, not the address: `/device/<code>` and `/join/<token>` carry what signs somebody
	// in or connects them, and a log is no place for that. An address with no route has no token
	// this app knows.
	const where = event.route.id ?? event.url.pathname;
	console.error(`[ref ${ref}] ${event.request.method} ${where} failed:`, error);
	return { message: `Something broke on our side (ref ${ref})`, ref };
};
