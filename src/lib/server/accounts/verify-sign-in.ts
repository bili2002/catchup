// Signing in with a username and password.
//
// One answer, `wrong`, for "nobody has that username", "that person has no password" and "wrong
// password", each after exactly one hash, so neither the words nor the time tell them apart.
//
// Wrong tries are limited per username and per client address. The username's limits are never
// keyed on the address (a guesser changes address freely) and count the same whether the
// username exists. The limits are read before anything is hashed and counted only for tries that
// turned out wrong; nothing clears them, a right password included. The way out of a username
// somebody else keeps locked is a reset link, which is behind neither limit.

import { eq } from 'drizzle-orm';
import { busy, withHashSlot } from '#lib/server/accounts/hash-gate.ts';
import { hashInSlot, verifyInSlot } from '#lib/server/accounts/hash.ts';
import { PASSWORD_MAX_TYPED, passwordToVerify } from '#lib/server/accounts/password-rules.ts';
import {
	isUsernameShaped,
	normaliseUsername,
	USERNAME_MAX_TYPED
} from '#lib/server/accounts/usernames.ts';
import { UNKNOWN_ADDRESS } from '#lib/server/client-address.ts';
import type { Db } from '#lib/server/db/open.ts';
import { passwords, users, type User } from '#lib/server/db/schema.ts';
import { allow, spent } from '#lib/server/rate-limit.ts';
import { err, ok, type Result } from '#lib/server/result.ts';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Wrong tries one username gets in `SIGN_IN_WINDOW_MS`, whoever makes them. */
export const SIGN_IN_TRIES = 5;
export const SIGN_IN_WINDOW_MS = 10 * MINUTE_MS;
/** And in `SIGN_IN_DAILY_WINDOW_MS`: slow guessing runs out too. */
export const SIGN_IN_DAILY_TRIES = 30;
export const SIGN_IN_DAILY_WINDOW_MS = DAY_MS;
/** Wrong tries one client address gets in `SIGN_IN_ADDRESS_WINDOW_MS`, whatever the usernames. */
export const SIGN_IN_ADDRESS_TRIES = 20;
export const SIGN_IN_ADDRESS_WINDOW_MS = 10 * MINUTE_MS;

type Limit = { key: string; tries: number; windowMs: number; refusal: string };

function wrong() {
	return err('wrong', 'Wrong username or password');
}

/**
 * The person whose username and password these are.
 *
 * - `wrong`: see the top of this file. Counted against the username and the address.
 * - `refused`: a limit is used up (the message says how long to wait), or the server is hashing
 *   too much at once ("try again in a moment"). Nothing was hashed and nothing counted; while a
 *   limit is used up the right password is refused too, or the limit would only hide answers.
 *
 * A successful sign-in replaces a hash made at an older cost with one at today's.
 */
export async function verifySignIn(
	db: Db,
	typed: { username: string; password: string },
	clientAddress: string,
	now: number
): Promise<Result<User, 'wrong' | 'refused'>> {
	// Lengths as typed, before anything is normalised: text longer than a username or password
	// could ever need is wrong as it stands, and normalising half a megabyte would hold up
	// everybody else.
	const overlong =
		typed.username.length > USERNAME_MAX_TYPED || typed.password.length > PASSWORD_MAX_TYPED;
	const username = overlong ? '' : normaliseUsername(typed.username);
	const password = overlong ? null : passwordToVerify(typed.password);
	// Text that cannot be a username is nobody's, and is not made a key: it may be any length.
	const shaped = !overlong && isUsernameShaped(username);

	const limits: Limit[] = [];
	if (shaped) {
		limits.push(
			{
				key: `sign-in-day:${username}`,
				tries: SIGN_IN_DAILY_TRIES,
				windowMs: SIGN_IN_DAILY_WINDOW_MS,
				refusal:
					'Too many wrong tries today. Try again tomorrow, or ask the friend who invited you for a reset link.'
			},
			{
				key: `sign-in:${username}`,
				tries: SIGN_IN_TRIES,
				windowMs: SIGN_IN_WINDOW_MS,
				refusal: 'Too many wrong tries. Wait 10 minutes, then try again.'
			}
		);
	}
	// `UNKNOWN_ADDRESS` is what every visitor shares when the proxy sent no address: limiting it
	// would let twenty wrong tries by anyone lock everybody out.
	if (clientAddress !== UNKNOWN_ADDRESS) {
		limits.push({
			key: `sign-in-address:${clientAddress}`,
			tries: SIGN_IN_ADDRESS_TRIES,
			windowMs: SIGN_IN_ADDRESS_WINDOW_MS,
			refusal: 'Too many wrong tries from this connection. Wait 10 minutes, then try again.'
		});
	}
	const usedUp = () => {
		const limit = limits.find(({ key, tries }) => spent(key, tries, now));
		return limit ? err('refused', limit.refusal) : null;
	};
	const countedWrong = () => {
		for (const { key, tries, windowMs } of limits) allow(key, tries, windowMs, now);
		return wrong();
	};

	const stopped = usedUp();
	if (stopped) return stopped;

	// What could not be anybody's username or password is wrong without a hash. This depends on
	// the typed text alone, so it tells nothing about who exists.
	if (!shaped || password === null) return countedWrong();

	const checked = await withHashSlot(async () => {
		// Read again: a limit may have been reached while this request waited for its slot.
		const stoppedNow = usedUp();
		if (stoppedNow) return stoppedNow;
		const row = db
			.select({ userId: users.id, stored: passwords.hash })
			.from(users)
			.leftJoin(passwords, eq(passwords.userId, users.id))
			.where(eq(users.username, username))
			.get();
		const stored = row?.stored ?? null;
		const verdict = await verifyInSlot(stored, password);
		// Counted before the slot is given up, so the next one in line sees it when it reads.
		// (With nothing stored the verdict is always "no match".)
		if (!row || !verdict.matches) return countedWrong();
		const rehashed = verdict.outdated ? await hashInSlot(password) : null;
		return ok({ userId: row.userId, stored, rehashed });
	});
	if (!checked.ran) return busy();
	if (!checked.value.ok) return checked.value;
	const matched = checked.value.value;

	const user = db.transaction(
		(tx) => {
			// Decide again: the hash just verified must still be this person's. A password changed or
			// reset while this request was hashing makes what was typed the old one.
			const current = tx
				.select({ hash: passwords.hash })
				.from(passwords)
				.where(eq(passwords.userId, matched.userId))
				.get();
			if (current?.hash !== matched.stored) return null;
			if (matched.rehashed) {
				tx.update(passwords)
					.set({ hash: matched.rehashed, updatedAt: now })
					.where(eq(passwords.userId, matched.userId))
					.run();
			}
			return tx.select().from(users).where(eq(users.id, matched.userId)).get() ?? null;
		},
		{ behavior: 'immediate' }
	);
	return user ? ok(user) : countedWrong();
}
