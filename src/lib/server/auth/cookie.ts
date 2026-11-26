import type { Cookies } from '@sveltejs/kit';

export const SESSION_COOKIE = 'catchup_session';
export const SESSION_COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;

/**
 * Stores a session token in the browser for a year. Called again on use (see the `handle` hook),
 * so the year keeps rolling. HttpOnly, SameSite=Lax and Secure come from SvelteKit's defaults.
 */
export function setSessionCookie(cookies: Cookies, token: string): void {
	cookies.set(SESSION_COOKIE, token, { path: '/', maxAge: SESSION_COOKIE_MAX_AGE_S });
}

export function clearSessionCookie(cookies: Cookies): void {
	cookies.delete(SESSION_COOKIE, { path: '/' });
}
