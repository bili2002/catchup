// Password reset links: one-time, 24 hours, made by the owner for somebody who forgot.
//
// The token is a capability, like an invite or device link: only its hash is stored, and nothing
// may print or log an address under `/reset/`. The one place that prints one is
// `scripts/reset-link.mjs`, which makes its token and row exactly as `createPasswordReset` does.

import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import { isAdmin, notAdmin } from '#lib/server/accounts/admin.ts';
import {
	checkCredentials,
	isUsernameTaken,
	writePassword,
	type CredentialsErrorCode
} from '#lib/server/accounts/credentials.ts';
import { hashPassword } from '#lib/server/accounts/hash.ts';
import { checkPassword } from '#lib/server/accounts/password-rules.ts';
import { usernameTaken } from '#lib/server/accounts/usernames.ts';
import { deleteUnusedDeviceLinks } from '#lib/server/auth/device-links.ts';
import { revokeAllSessions } from '#lib/server/auth/sessions.ts';
import type { Db } from '#lib/server/db/open.ts';
import { passwordResets, users, type User } from '#lib/server/db/schema.ts';
import { hashToken, newId, newToken } from '#lib/server/ids.ts';
import { err, ok, type Result } from '#lib/server/result.ts';

export const PASSWORD_RESET_TTL_MS = 24 * 60 * 60 * 1000;

/** What `newToken()` makes: 43 base64url characters. Anything else is not looked up. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** One answer for a link that was used, has expired or never existed. */
function resetInvalid() {
	return err(
		'reset_invalid',
		"This link can't be used any more. Ask the friend who invited you to get you a new one."
	);
}

/** What makes a reset usable: this token, unused, unexpired. */
function usable(token: string, now: number) {
	return and(
		eq(passwordResets.tokenHash, hashToken(token)),
		isNull(passwordResets.usedAt),
		gt(passwordResets.expiresAt, now)
	);
}

/**
 * Makes a reset link's token for `userId`: works once, for 24 hours. Only for the owner
 * (`not_admin` otherwise), who may make one for anybody, themselves included. It replaces the
 * links made for that person earlier and not used: only the newest one sent works.
 *
 * The token is returned here and nowhere else, to be shown once; the database has its hash.
 */
export function createPasswordReset(
	db: Db,
	adminId: string,
	userId: string,
	now: number
): Result<{ token: string; expiresAt: number }, 'not_admin' | 'user_not_found'> {
	return db.transaction(
		(tx) => {
			if (!isAdmin(tx, adminId)) return notAdmin();
			const person = tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).get();
			if (!person) return err('user_not_found', 'That person is no longer here');
			tx.delete(passwordResets)
				.where(and(eq(passwordResets.userId, userId), isNull(passwordResets.usedAt)))
				.run();
			const token = newToken();
			const expiresAt = now + PASSWORD_RESET_TTL_MS;
			tx.insert(passwordResets)
				.values({
					id: newId(),
					userId,
					tokenHash: hashToken(token),
					createdBy: adminId,
					createdAt: now,
					expiresAt
				})
				.run();
			return ok({ token, expiresAt });
		},
		{ behavior: 'immediate' }
	);
}

/**
 * Whose password a link would reset, if the link is usable; otherwise null. Changes nothing, so
 * it is safe for a GET that a chat app may fetch for a preview. `needsUsername`: the person
 * joined before passwords existed and must choose a username along with the password. The id is
 * for comparing with whoever is signed in, not for showing.
 */
export function peekPasswordReset(
	db: Db,
	token: string,
	now: number
): { userId: string; displayName: string; username: string | null; needsUsername: boolean } | null {
	if (!TOKEN_SHAPE.test(token)) return null;
	const row = db
		.select({ userId: users.id, displayName: users.displayName, username: users.username })
		.from(passwordResets)
		.innerJoin(users, eq(users.id, passwordResets.userId))
		.where(usable(token, now))
		.get();
	return row ? { ...row, needsUsername: row.username === null } : null;
}

/**
 * The id of the person who used this link up, or null (never used, unknown, or cleaned up a day
 * after its use). For telling a signed-in person who opens their own used link again that it
 * worked; compare with `locals.user.id` and show nothing about anybody else.
 */
export function passwordResetUsedBy(db: Db, token: string): string | null {
	if (!TOKEN_SHAPE.test(token)) return null;
	const row = db
		.select({ userId: passwordResets.userId })
		.from(passwordResets)
		.where(and(eq(passwordResets.tokenHash, hashToken(token)), isNotNull(passwordResets.usedAt)))
		.get();
	return row?.userId ?? null;
}

/**
 * Uses a reset link up: sets its person's password, signs them out everywhere and deletes their
 * unused sign-in links and codes, and returns them so the caller can sign this browser in.
 *
 * - `username` is required (and checked like any new username) when the person has none; for a
 *   person who has one it is ignored: a username is never changed.
 * - `reset_invalid`: used, expired or unknown. An unknown link costs no hash.
 * - A refusal of the username or password, or `refused` (the server is hashing too much at once),
 *   leaves the link unused: fix it and send the form again.
 * - Behind neither sign-in limit: this is the way out for a person whose username somebody else
 *   keeps locked.
 */
export async function redeemPasswordReset(
	db: Db,
	token: string,
	input: { password: string; username?: string },
	now: number
): Promise<Result<User, 'reset_invalid' | CredentialsErrorCode | 'refused'>> {
	const found = peekPasswordReset(db, token, now);
	if (!found) return resetInvalid();

	let chosenUsername: string | null = null;
	let password: string;
	if (found.username === null) {
		const checked = checkCredentials(
			db,
			{ username: input.username ?? '', password: input.password },
			found.displayName
		);
		if (!checked.ok) return checked;
		chosenUsername = checked.value.username;
		password = checked.value.password;
	} else {
		const checked = checkPassword(input.password, {
			username: found.username,
			displayName: found.displayName
		});
		if (!checked.ok) return checked;
		password = checked.value;
	}

	const hashed = await hashPassword(password);
	if (!hashed.ok) return hashed;

	try {
		return db.transaction(
			(tx) => {
				// The one conditional UPDATE that makes a link single-use: of two requests racing on
				// it, only one gets a row back.
				const redeemed = tx
					.update(passwordResets)
					.set({ usedAt: now })
					.where(usable(token, now))
					.returning({ userId: passwordResets.userId })
					.get();
				if (!redeemed) return resetInvalid();
				const { userId } = redeemed;
				if (chosenUsername !== null) {
					// Somebody who chose a username in the meantime keeps the one they chose.
					tx.update(users)
						.set({ username: chosenUsername })
						.where(and(eq(users.id, userId), isNull(users.username)))
						.run();
				}
				writePassword(tx, userId, hashed.value, now);
				revokeAllSessions(tx, userId, now);
				deleteUnusedDeviceLinks(tx, userId);
				const user = tx.select().from(users).where(eq(users.id, userId)).get();
				if (!user) throw new Error('A password reset names a person who does not exist');
				return ok(user);
			},
			{ behavior: 'immediate' }
		);
	} catch (error) {
		// Thrown out of the transaction, so the link is still unused.
		if (isUsernameTaken(error)) return usernameTaken();
		throw error;
	}
}
