// The typed sign-in code: 8 characters shown on a device where somebody is signed in, typed on
// one where they are not. It is the way in when a link cannot be opened, as in an app on an
// iPhone's Home Screen, which has no address bar.
//
// A code is only about 40 bits, so this is the one place where one may meet the database, and it
// is behind a limit on wrong tries.

import { and, eq, isNull, sql } from 'drizzle-orm';
import {
	createDeviceLink,
	redeemDeviceLink,
	SHORT_CODE_ALPHABET,
	SHORT_CODE_LENGTH
} from '#lib/server/auth/device-links.ts';
import type { Db } from '#lib/server/db/open.ts';
import { deviceLinks, type User } from '#lib/server/db/schema.ts';
import { allow, spent } from '#lib/server/rate-limit.ts';
import { err, ok, type Result } from '#lib/server/result.ts';

const MINUTE_MS = 60 * 1000;

export const SIGN_IN_CODE_TTL_MS = 10 * MINUTE_MS;
/** Wrong tries one address gets in `SIGN_IN_CODE_WINDOW_MS` before every try from it is refused. */
export const SIGN_IN_CODE_TRIES = 5;
export const SIGN_IN_CODE_WINDOW_MS = 10 * MINUTE_MS;

const SEPARATORS = /[\s-]+/g;

/**
 * A code that signs one device in as `userId`: works once, for 10 minutes. It replaces the typed
 * codes that person had not used yet: once a new code is on the screen, one seen there earlier
 * (over a shoulder, in a screenshot) opens nothing.
 *
 * The table has no column for what kind of link a row is. A typed code is known by two things
 * together: no session made it (unlike a manifest code), and it lasts exactly
 * `SIGN_IN_CODE_TTL_MS` (an "add another device" link lasts 15 minutes and is left alone).
 * Nothing else may make a link that fits both.
 */
export function createSignInCode(
	db: Db,
	userId: string,
	now: number
): { code: string; expiresAt: number } {
	return db.transaction(
		() => {
			// Through `db`, not a transaction handle: with better-sqlite3 it is the same connection.
			db.delete(deviceLinks)
				.where(
					and(
						eq(deviceLinks.userId, userId),
						isNull(deviceLinks.sessionId),
						isNull(deviceLinks.usedAt),
						sql`${deviceLinks.expiresAt} - ${deviceLinks.createdAt} = ${SIGN_IN_CODE_TTL_MS}`
					)
				)
				.run();
			const code = createDeviceLink(db, userId, { ttlMs: SIGN_IN_CODE_TTL_MS, short: true }, now);
			return { code, expiresAt: now + SIGN_IN_CODE_TTL_MS };
		},
		{ behavior: 'immediate' }
	);
}

/**
 * What was typed, as a code would be written: upper case, without the spaces or hyphens people
 * put in the middle. Null if that is not 8 characters a code can contain.
 */
export function normalizeSignInCode(typed: string): string | null {
	const code = typed.replace(SEPARATORS, '').toUpperCase();
	if (code.length !== SHORT_CODE_LENGTH) return null;
	for (const character of code) {
		if (!SHORT_CODE_ALPHABET.includes(character)) return null;
	}
	return code;
}

/**
 * Uses a typed code up and returns its person.
 *
 * - `malformed`: not 8 characters a code can contain. Neither looked up nor counted, because it
 *   could not have been right.
 * - `wrong`: no unused, unexpired code like it. Counted against `clientAddress`.
 * - `refused`: that address has had 5 wrong tries in 10 minutes. The database is not asked, so a
 *   right code is refused too: otherwise the limit would only hide the answers, not stop the
 *   guessing.
 */
export function redeemSignInCode(
	db: Db,
	typed: string,
	clientAddress: string,
	now: number
): Result<User, 'malformed' | 'wrong' | 'refused'> {
	const code = normalizeSignInCode(typed);
	if (!code) {
		return err('malformed', 'A sign-in code is 8 letters and digits. Check it and type it again.');
	}
	const key = `sign-in-code:${clientAddress}`;
	if (spent(key, SIGN_IN_CODE_TRIES, now)) {
		return err(
			'refused',
			'Too many wrong codes from this connection. Wait 10 minutes, then get a new code and try again.'
		);
	}
	const user = redeemDeviceLink(db, code, now);
	if (user) return ok(user);
	allow(key, SIGN_IN_CODE_TRIES, SIGN_IN_CODE_WINDOW_MS, now);
	return err(
		'wrong',
		"That code didn't work. It was mistyped, used already, or made more than 10 minutes ago. Get a new one and try again."
	);
}
