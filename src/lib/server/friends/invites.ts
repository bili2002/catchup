import { timingSafeEqual } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import {
	isUsernameTaken,
	usernameIsTaken,
	writePassword,
	type Credentials,
	type CredentialsErrorCode
} from '#lib/server/accounts/credentials.ts';
import { busy } from '#lib/server/accounts/hash-gate.ts';
import { hashPassword } from '#lib/server/accounts/hash.ts';
import { checkPassword } from '#lib/server/accounts/password-rules.ts';
import { checkUsername, usernameTaken } from '#lib/server/accounts/usernames.ts';
import { addressBlock } from '#lib/server/client-address.ts';
import type { Db } from '#lib/server/db/open.ts';
import { users, type User } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { hashToken, newToken } from '#lib/server/ids.ts';
import { allow, spent } from '#lib/server/rate-limit.ts';
import { err, ok, type Result } from '#lib/server/result.ts';
import { checkName, createUser, type NameErrorCode } from '#lib/server/users/index.ts';
import { SIGN_UP_LIMIT_MESSAGE } from '#lib/sign-up.ts';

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
 * The name, username and password rules: the typed text alone, telling nothing about anyone, so
 * what they refuse is never counted against a limit. The username and password as they are kept.
 */
function checkTyped(
	input: JoinInput & { credentials: Credentials }
): Result<Credentials, NameErrorCode | CredentialsErrorCode> {
	const name = checkName(input.displayName);
	if (!name.ok) return name;
	const username = checkUsername(input.credentials.username);
	if (!username.ok) return username;
	const password = checkPassword(input.credentials.password, {
		username: username.value,
		displayName: name.value
	});
	if (!password.ok) return password;
	return ok({ username: username.value, password: password.value });
}

type Limit = { key: string; limit: number; windowMs: number };

/** Whether any of `limits` is used up. Only looks: nothing is counted. */
function anySpent(limits: Limit[], now: number): boolean {
	return limits.some(({ key, limit }) => spent(key, limit, now));
}

/** Counts one try against every one of `limits`. */
function countTry(limits: Limit[], now: number): void {
	for (const { key, limit, windowMs } of limits) allow(key, limit, windowMs, now);
}

/**
 * "Taken" answers one visitor (`addressBlock` of their address) may get through invite links in
 * `INVITE_TAKEN_ADDRESS_WINDOW_MS`.
 */
export const INVITE_TAKEN_ADDRESS_LIMIT = 5;
export const INVITE_TAKEN_ADDRESS_WINDOW_MS = 60 * 60 * 1000;
/** "Taken" answers one invite link may give, to everyone together, in `INVITE_TAKEN_LINK_WINDOW_MS`. */
export const INVITE_TAKEN_LINK_LIMIT = 10;
export const INVITE_TAKEN_LINK_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The limits on "taken" answers for a join through `inviter`'s link (null: the setup link, which
 * has no link of a person to count against) from `clientAddress`. Keyed on the link's token, so a
 * new link starts with a fresh count.
 */
function takenLimits(inviter: Pick<User, 'inviteToken'> | null, clientAddress: string): Limit[] {
	const visitor = {
		key: `invite-taken:${addressBlock(clientAddress)}`,
		limit: INVITE_TAKEN_ADDRESS_LIMIT,
		windowMs: INVITE_TAKEN_ADDRESS_WINDOW_MS
	};
	if (!inviter) return [visitor];
	const link = {
		key: `invite-taken-link:${inviter.inviteToken}`,
		limit: INVITE_TAKEN_LINK_LIMIT,
		windowMs: INVITE_TAKEN_LINK_WINDOW_MS
	};
	return [visitor, link];
}

/** Sign-ups one visitor (`addressBlock` of their address) may try in `SIGN_UP_ADDRESS_WINDOW_MS`. */
export const SIGN_UP_ADDRESS_LIMIT = 3;
export const SIGN_UP_ADDRESS_WINDOW_MS = 60 * 60 * 1000;
/** Sign-ups everybody together may try in `SIGN_UP_TOTAL_WINDOW_MS`. */
export const SIGN_UP_TOTAL_LIMIT = 20;
export const SIGN_UP_TOTAL_WINDOW_MS = 24 * 60 * 60 * 1000;

export { SIGN_UP_LIMIT_MESSAGE } from '#lib/sign-up.ts';

/** Sign-up is closed: a limit is used up, nobody has set Catchup up yet, or the bot check is off. */
export function signUpClosed() {
	return err('refused', SIGN_UP_LIMIT_MESSAGE);
}

/**
 * How a person comes to exist, which decides everything about them that is not typed:
 * - `setup`: the setup link while nobody exists. The first person, the owner (`is_admin`).
 * - `invite`: a friend's invite link. Friends with the inviter from the first moment.
 * - `open`: the sign-up page. Nobody's friend, never the owner, and only once somebody exists.
 */
type Joining = { kind: 'setup' } | { kind: 'invite'; inviterId: string } | { kind: 'open' };

/**
 * The one transaction of joining: the person, their username and password hash (`account`) and,
 * for an invite, the friendship, together or not at all. Whether anybody exists is decided again
 * in here, so a setup and a sign-up racing each other cannot both win. A username somebody took
 * in the meantime makes this throw, with nothing kept.
 */
function join(
	db: Db,
	joining: Joining,
	input: JoinInput,
	account: { username: string; hash: string },
	now: number
): Result<User, JoinErrorCode | 'refused'> {
	return db.transaction(
		() => {
			// The calls below go through `db`, not the transaction handle: with better-sqlite3 both
			// are the same connection, so they are part of this transaction.
			const anybody = hasAnyUser(db);
			if (joining.kind === 'setup' && anybody) return inviteInvalid();
			if (joining.kind === 'open' && !anybody) return signUpClosed();
			const created = createUser(db, input, now);
			if (!created.ok) return created;
			const user = db
				.update(users)
				.set({ username: account.username, isAdmin: joining.kind === 'setup' })
				.where(eq(users.id, created.value.id))
				.returning()
				.get();
			writePassword(db, user.id, account.hash, now);
			if (joining.kind === 'invite') addFriendship(db, user.id, joining.inviterId, now);
			return ok(user);
		},
		{ behavior: 'immediate' }
	);
}

/**
 * Hashes the password of credentials that passed every check and creates the person in `join`.
 * `refused` when the server is hashing too much at once; `username_taken` when somebody took
 * the username while this was hashing. The password stops here: only the name and zone go on.
 */
async function createAccount(
	db: Db,
	joining: Joining,
	input: JoinInput,
	checked: Credentials,
	now: number
): Promise<Result<User, JoinErrorCode | 'username_taken' | 'refused'>> {
	const hashed = await hashPassword(checked.password);
	if (!hashed.ok) return hashed;
	try {
		return join(
			db,
			joining,
			{ displayName: input.displayName, tz: input.tz },
			{ username: checked.username, hash: hashed.value },
			now
		);
	} catch (error) {
		if (isUsernameTaken(error)) return usernameTaken();
		throw error;
	}
}

/**
 * Creates the person who opened `inviter`'s invite link, with the username and password they
 * chose, and makes the two friends. With `null` (the setup link) this is the first account, which
 * is the owner, refused as `invite_invalid` if somebody exists by now. One transaction: a failure
 * leaves no person without the friendship or without their way to sign in.
 *
 * In this order, so that "taken" cannot be asked about without end by anyone holding a link:
 * 1. the setup link once somebody exists: `invite_invalid`;
 * 2. the name, username and password rules (the typed text alone, not counted);
 * 3. the limits on "taken" answers: `INVITE_TAKEN_ADDRESS_LIMIT` per visitor (`addressBlock` of
 *    `clientAddress`) and, for a person's link, `INVITE_TAKEN_LINK_LIMIT` per link. Once either is
 *    used up the answer is `busy()`, the same as when the server is hashing too much, before the
 *    username is looked up or anything is hashed;
 * 4. whether the username is taken, counted against both limits only when it is (somebody joining
 *    with a free one never counts);
 * 5. the hash, then the transaction.
 *
 * Steps 3 and 4 run with nothing awaited between them, so posts arriving together are counted one
 * by one. A refused name, username or password, a username somebody else has, or `refused`
 * creates nobody.
 */
export async function joinByInvite(
	db: Db,
	inviter: Pick<User, 'id' | 'inviteToken'> | null,
	input: JoinInput & { credentials: Credentials },
	clientAddress: string,
	now: number
): Promise<Result<User, JoinErrorCode | CredentialsErrorCode | 'refused'>> {
	if (inviter === null && hasAnyUser(db)) return inviteInvalid();
	const checked = checkTyped(input);
	if (!checked.ok) return checked;

	const limits = takenLimits(inviter, clientAddress);
	if (anySpent(limits, now)) return busy();
	if (usernameIsTaken(db, checked.value.username)) {
		countTry(limits, now);
		return usernameTaken();
	}

	const joining: Joining =
		inviter === null ? { kind: 'setup' } : { kind: 'invite', inviterId: inviter.id };
	return createAccount(db, joining, input, checked.value, now);
}

/**
 * Creates a person from the sign-up page, without an invite: never the owner, nobody's friend.
 * Connecting happens afterwards, through somebody's invite link or a shared slot.
 *
 * In this order, so that neither the hash nor the "taken" answer can be had for free:
 * 1. the name, username and password rules: the typed text alone, telling nothing about anyone;
 * 2. nobody exists yet: refused, the first person comes through the setup link (or the setup
 *    link would stop working with nobody the owner);
 * 3. the limits, counted for every try that got this far, before the username is looked up:
 *    `SIGN_UP_ADDRESS_LIMIT` per visitor (`addressBlock`) and `SIGN_UP_TOTAL_LIMIT` for everyone
 *    together. A visitor (`UNKNOWN_ADDRESS` included: then everyone shares one count) learns
 *    whether a username is taken at most that often, and is hashed for at most that often;
 * 4. the username taken, the hash, then the transaction.
 *
 * Every limit refusal reads `SIGN_UP_LIMIT_MESSAGE`; `refused` also when the server is hashing too
 * much at once (its own message).
 */
export async function signUp(
	db: Db,
	input: JoinInput & { credentials: Credentials },
	clientAddress: string,
	now: number
): Promise<Result<User, NameErrorCode | CredentialsErrorCode | 'refused'>> {
	const checked = checkTyped(input);
	if (!checked.ok) return checked;
	if (!hasAnyUser(db)) return signUpClosed();

	// Looked at and counted with nothing awaited in between, so posts arriving together are
	// counted one by one.
	const limits = [
		{
			key: `sign-up:${addressBlock(clientAddress)}`,
			limit: SIGN_UP_ADDRESS_LIMIT,
			windowMs: SIGN_UP_ADDRESS_WINDOW_MS
		},
		{ key: 'sign-up-total', limit: SIGN_UP_TOTAL_LIMIT, windowMs: SIGN_UP_TOTAL_WINDOW_MS }
	];
	if (anySpent(limits, now)) return signUpClosed();
	countTry(limits, now);

	if (usernameIsTaken(db, checked.value.username)) return usernameTaken();
	const created = await createAccount(db, { kind: 'open' }, input, checked.value, now);
	if (created.ok) return created;
	const { code, message } = created.error;
	// Only a setup is refused that way.
	if (code === 'invite_invalid') throw new Error('A sign-up was refused as an invite');
	return err(code, message);
}
