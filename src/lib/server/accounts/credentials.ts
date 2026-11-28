// A person's username and password: choosing them, and changing the password.
//
// Every function that hashes follows one order, because better-sqlite3 refuses a transaction
// function that returns a promise: cheap checks first, then `await` the hash, then ONE synchronous
// `immediate` transaction that decides again and writes. Whether a username is taken is decided
// in the end by the unique index, not by the look taken before the hash.
//
// Queries here go through the query builder only, never raw `sql` with a value in it: a failure
// then arrives as a plain SqliteError that names a column and carries no value, so it can be
// rethrown (and logged under a reference) without a username or a hash going with it.

import { and, eq, isNull } from 'drizzle-orm';
import { busy, withHashSlot } from '#lib/server/accounts/hash-gate.ts';
import { hashInSlot, hashPassword, verifyInSlot } from '#lib/server/accounts/hash.ts';
import {
	checkPassword,
	passwordToVerify,
	type PasswordErrorCode
} from '#lib/server/accounts/password-rules.ts';
import {
	checkUsername,
	usernameTaken,
	type UsernameErrorCode
} from '#lib/server/accounts/usernames.ts';
import { deleteUnusedDeviceLinks } from '#lib/server/auth/device-links.ts';
import { revokeAllSessions } from '#lib/server/auth/sessions.ts';
import type { Db } from '#lib/server/db/open.ts';
import { passwords, users, type User } from '#lib/server/db/schema.ts';
import { allow, spent } from '#lib/server/rate-limit.ts';
import { err, ok, type Result } from '#lib/server/result.ts';

export type Credentials = { username: string; password: string };
export type CredentialsErrorCode = UsernameErrorCode | PasswordErrorCode;

/** Wrong current passwords one person gets in `CHANGE_PASSWORD_WINDOW_MS` before being refused. */
export const CHANGE_PASSWORD_TRIES = 5;
export const CHANGE_PASSWORD_WINDOW_MS = 10 * 60 * 1000;

function userNotFound() {
	return err('user_not_found', 'This account no longer exists');
}

function alreadySet() {
	return err('already_set', 'You already have a username and password');
}

function wrongCurrent() {
	return err('wrong_current', "That's not your current password");
}

/**
 * The cheap checks on a username and password somebody typed, before a hash is spent on them:
 * both follow the rules, and nobody has the username right now. Returns them as they would be
 * stored and hashed. `displayName` is the name of the person they are for.
 */
export function checkCredentials(
	db: Db,
	typed: Credentials,
	displayName: string
): Result<Credentials, CredentialsErrorCode> {
	const username = checkUsername(typed.username);
	if (!username.ok) return username;
	if (usernameIsTaken(db, username.value)) return usernameTaken();
	const password = checkPassword(typed.password, { username: username.value, displayName });
	if (!password.ok) return password;
	return ok({ username: username.value, password: password.value });
}

/** Whether somebody has `username` (as `checkUsername` returns it) right now. */
export function usernameIsTaken(db: Db, username: string): boolean {
	return (
		db.select({ id: users.id }).from(users).where(eq(users.username, username)).get() !== undefined
	);
}

/**
 * Whether a failed write was the unique index on usernames refusing a second holder. The error's
 * message names the column and nothing else.
 */
export function isUsernameTaken(error: unknown): boolean {
	return (
		error instanceof Error &&
		'code' in error &&
		error.code === 'SQLITE_CONSTRAINT_UNIQUE' &&
		error.message.includes('users.username')
	);
}

/** Stores a person's password hash, replacing the one they had. Inside the caller's transaction. */
export function writePassword(tx: Db, userId: string, hash: string, now: number): void {
	tx.insert(passwords)
		.values({ userId, hash, updatedAt: now })
		.onConflictDoUpdate({ target: passwords.userId, set: { hash, updatedAt: now } })
		.run();
}

/**
 * Gives a username and password to a person who has none (somebody who joined before passwords
 * existed). Nobody's sessions change. `already_set` for a person who has a username: a username
 * is never changed, and a password is changed with `changePassword`.
 */
export async function setCredentials(
	db: Db,
	userId: string,
	typed: Credentials,
	now: number
): Promise<Result<User, CredentialsErrorCode | 'already_set' | 'user_not_found' | 'refused'>> {
	const user = db.select().from(users).where(eq(users.id, userId)).get();
	if (!user) return userNotFound();
	if (user.username !== null) return alreadySet();
	const checked = checkCredentials(db, typed, user.displayName);
	if (!checked.ok) return checked;

	const hashed = await hashPassword(checked.value.password);
	if (!hashed.ok) return hashed;

	try {
		return db.transaction(
			(tx) => {
				const saved = tx
					.update(users)
					.set({ username: checked.value.username })
					.where(and(eq(users.id, userId), isNull(users.username)))
					.returning()
					.get();
				if (!saved) {
					const gone = !tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).get();
					return gone ? userNotFound() : alreadySet();
				}
				writePassword(tx, userId, hashed.value, now);
				return ok(saved);
			},
			{ behavior: 'immediate' }
		);
	} catch (error) {
		// Thrown out of the transaction, so nothing of it was kept.
		if (isUsernameTaken(error)) return usernameTaken();
		throw error;
	}
}

/**
 * Changes a person's password, given the current one. On success every other session of theirs
 * is signed out (`keepSessionId` is the one asking, which stays) and all their unused sign-in
 * links and codes are deleted: whoever knew the old password keeps nothing.
 *
 * - `wrong_current` is counted: after 5 in 10 minutes the next tries are `refused` without a
 *   hash, so a borrowed phone cannot be used to guess the password at leisure.
 * - `refused` also when the server is hashing too much at once; the message says which.
 */
export async function changePassword(
	db: Db,
	userId: string,
	input: { current: string; next: string; keepSessionId: string | null },
	now: number
): Promise<
	Result<void, PasswordErrorCode | 'wrong_current' | 'no_password' | 'user_not_found' | 'refused'>
> {
	const row = db
		.select({ user: users, hash: passwords.hash })
		.from(users)
		.leftJoin(passwords, eq(passwords.userId, users.id))
		.where(eq(users.id, userId))
		.get();
	if (!row) return userNotFound();
	const { user, hash: stored } = row;
	if (user.username === null || stored === null) {
		return err('no_password', 'Choose a username and password first');
	}
	const next = checkPassword(input.next, {
		username: user.username,
		displayName: user.displayName
	});
	if (!next.ok) return next;

	const key = `change-password:${userId}`;
	const tooMany = () =>
		spent(key, CHANGE_PASSWORD_TRIES, now)
			? err('refused', 'Too many wrong tries. Wait 10 minutes, then try again.')
			: null;
	const countedWrong = () => {
		allow(key, CHANGE_PASSWORD_TRIES, CHANGE_PASSWORD_WINDOW_MS, now);
		return wrongCurrent();
	};
	const stopped = tooMany();
	if (stopped) return stopped;
	// Text that could not be anybody's password is wrong without a hash, as when signing in.
	const current = passwordToVerify(input.current);
	if (current === null) return countedWrong();

	const hashed = await withHashSlot(async () => {
		// Read again: the limit may have been reached while this request waited for its slot.
		const stoppedNow = tooMany();
		if (stoppedNow) return stoppedNow;
		const verdict = await verifyInSlot(stored, current);
		// Counted before the slot is given up, so the next one in line sees it when it reads.
		if (!verdict.matches) return countedWrong();
		return ok(await hashInSlot(next.value));
	});
	if (!hashed.ran) return busy();
	if (!hashed.value.ok) return hashed.value;
	const fresh = hashed.value.value;

	return db.transaction(
		(tx) => {
			// Only over the very hash that was verified: if the password was changed or reset while
			// this request was hashing, what was typed as "current" no longer is.
			const changed = tx
				.update(passwords)
				.set({ hash: fresh, updatedAt: now })
				.where(and(eq(passwords.userId, userId), eq(passwords.hash, stored)))
				.run().changes;
			if (changed !== 1) return wrongCurrent();
			revokeAllSessions(tx, userId, now, { except: input.keepSessionId });
			deleteUnusedDeviceLinks(tx, userId);
			return ok(undefined);
		},
		{ behavior: 'immediate' }
	);
}
