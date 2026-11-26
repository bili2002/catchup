import { redirect } from '@sveltejs/kit';
import type { Handle, ServerInit } from '@sveltejs/kit/hooks';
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

export const handle: Handle = ({ event, resolve }) => {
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
	return resolve(event);
};
