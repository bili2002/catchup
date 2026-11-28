import { timingSafeEqual } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import {
	checkCredentials,
	isUsernameTaken,
	writePassword,
	type Credentials,
	type CredentialsErrorCode
} from '#lib/server/accounts/credentials.ts';
import { hashPassword } from '#lib/server/accounts/hash.ts';
import { usernameTaken } from '#lib/server/accounts/usernames.ts';
import type { Db } from '#lib/server/db/open.ts';
import { users, type User } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { hashToken, newToken } from '#lib/server/ids.ts';
import { allow } from '#lib/server/rate-limit.ts';
import { err, ok, type Result } from '#lib/server/result.ts';
import { checkName, createUser, type NameErrorCode } from '#lib/server/users/index.ts';

/** How many invite links that lead nowhere one client address may open in a window. */
export const BAD_INVITE_LIMIT = 10;
export const BAD_INVITE_WINDOW_MS = 10 * 60 * 1000;

export const INVITE_INVALID_MESSAGE =
	'This invite link is no longer valid — ask your friend for a new one.';

/** The person whose personal invite link carries `token`, or null. */
export function findUserByInviteToken(db: Db, token: string): User | null {
	return db.select().from(users).where(eq(users.inviteToken, token)).get() ?? null;
}

/**
 * Gives a person a new invite link and returns its token. The old link stops working at once,
 * for everyone it was shared with. Throws if the person does not exist.
 */
export function rotateInviteToken(db: Db, userId: string): string {
	const row = db
		.update(users)
		.set({ inviteToken: newToken() })
		.where(eq(users.id, userId))
		.returning({ inviteToken: users.inviteToken })
		.get();
	if (!row) throw new Error(`Cannot rotate the invite link of unknown user ${userId}`);
	return row.inviteToken;
}

function hasAnyUser(db: Db): boolean {
	return (
		db
			.select({ found: sql<number>`1` })
			.from(users)
			.limit(1)
			.get() !== undefined
	);
}

/** Compares hashes, so neither the length of the setup token nor its content shows in timing. */
function isSetupToken(token: string, setupToken: string | undefined): boolean {
	if (!setupToken) return false;
	return timingSafeEqual(
		Buffer.from(hashToken(token), 'hex'),
		Buffer.from(hashToken(setupToken), 'hex')
	);
}

export type InviteLookup =
	/** A person's invite link. */
	| { kind: 'friend'; inviter: User }
	/** The setup link, while nobody has joined yet: opening it creates the first account. */
	| { kind: 'setup' }
	/** No such link (never existed, replaced by a new one, or the setup link after first use). */
	| { kind: 'unknown' }
	/** No such link, and this client address has opened too many of those lately. */
	| { kind: 'refused' };

/**
 * What the token in `/join/<token>` stands for. Every token that leads nowhere counts against
 * `clientAddress`: after `BAD_INVITE_LIMIT` of them in `BAD_INVITE_WINDOW_MS` the next ones are
 * `refused` rather than `unknown`. A link that does exist always works, so a shared address (an
 * office, a misconfigured proxy) cannot lock anybody out of joining.
 */
export function lookUpInvite(
	db: Db,
	token: string,
	options: { setupToken: string | undefined; clientAddress: string },
	now: number
): InviteLookup {
	const inviter = findUserByInviteToken(db, token);
	if (inviter) return { kind: 'friend', inviter };
	if (isSetupToken(token, options.setupToken) && !hasAnyUser(db)) return { kind: 'setup' };
	return allow(`join:${options.clientAddress}`, BAD_INVITE_LIMIT, BAD_INVITE_WINDOW_MS, now)
		? { kind: 'unknown' }
		: { kind: 'refused' };
}

type JoinInput = { displayName: string; tz?: string | null };
type JoinErrorCode = NameErrorCode | 'invite_invalid';

function inviteInvalid() {
	return err('invite_invalid', INVITE_INVALID_MESSAGE);
}

/**
 * The one transaction of joining: the person, their username and password hash (`account`) and
 * the friendship, together or not at all. The first account (no inviter) is the owner. A username
 * somebody took in the meantime makes this throw, with nothing kept.
 */
function join(
	db: Db,
	inviterId: string | null,
	input: JoinInput,
	account: { username: string; hash: string },
	now: number
): Result<User, JoinErrorCode> {
	return db.transaction(
		() => {
			// The calls below go through `db`, not the transaction handle: with better-sqlite3 both
			// are the same connection, so they are part of this transaction.
			if (inviterId === null && hasAnyUser(db)) return inviteInvalid();
			const created = createUser(db, input, now);
			if (!created.ok) return created;
			const user = db
				.update(users)
				.set({ username: account.username, isAdmin: inviterId === null })
				.where(eq(users.id, created.value.id))
				.returning()
				.get();
			writePassword(db, user.id, account.hash, now);
			if (inviterId !== null) addFriendship(db, user.id, inviterId, now);
			return ok(user);
		},
		{ behavior: 'immediate' }
	);
}

/**
 * Creates the person who opened an invite link, with the username and password they chose. With
 * an `inviterId` the two become friends; with `null` (the setup link) this is the first account,
 * which is the owner, refused as `invite_invalid` if somebody exists by now. One transaction: a
 * failure leaves no person without the friendship or without their way to sign in.
 *
 * Cheap checks first, then the hash, then that transaction: a refused name, username or
 * password, a username somebody else has, or `refused` (the server is hashing too much at once)
 * creates nobody.
 */
export async function joinByInvite(
	db: Db,
	inviterId: string | null,
	input: JoinInput & { credentials: Credentials },
	now: number
): Promise<Result<User, JoinErrorCode | CredentialsErrorCode | 'refused'>> {
	const name = checkName(input.displayName);
	if (!name.ok) return name;
	if (inviterId === null && hasAnyUser(db)) return inviteInvalid();
	const checked = checkCredentials(db, input.credentials, name.value);
	if (!checked.ok) return checked;

	const hashed = await hashPassword(checked.value.password);
	if (!hashed.ok) return hashed;

	try {
		// Only the name and zone go on to where the person is created: the password stops here.
		return join(
			db,
			inviterId,
			{ displayName: input.displayName, tz: input.tz },
			{ username: checked.value.username, hash: hashed.value },
			now
		);
	} catch (error) {
		if (isUsernameTaken(error)) return usernameTaken();
		throw error;
	}
}
