import { randomInt } from 'node:crypto';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import { deviceLinks, users, type User } from '#lib/server/db/schema.ts';
import { hashToken, newId, newToken } from '#lib/server/ids.ts';

/** No 0/O, 1/I/L: the code is read off one screen and typed into another. */
export const SHORT_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const SHORT_CODE_LENGTH = 8;

function newShortCode(): string {
	let code = '';
	for (let i = 0; i < SHORT_CODE_LENGTH; i++) {
		code += SHORT_CODE_ALPHABET[randomInt(SHORT_CODE_ALPHABET.length)];
	}
	return code;
}

/** A typed short code may arrive in lower case or with stray spaces; a link token is left alone. */
function hashOf(token: string): string {
	const trimmed = token.trim();
	return hashToken(trimmed.length === SHORT_CODE_LENGTH ? trimmed.toUpperCase() : trimmed);
}

/**
 * Makes a one-time token that signs another device in as `userId`. With `short: true` it is an
 * 8-character code to type by hand (about 40 bits, the one exception to the 128-bit rule: give it
 * a short `ttlMs` and rate-limit the place that redeems it). Only the token's hash is stored.
 * `sessionId` records which session asked, for `findLiveDeviceLinkForSession`.
 */
export function createDeviceLink(
	db: Db,
	userId: string,
	options: { ttlMs: number; short?: boolean; sessionId?: string },
	now: number
): string {
	// A short code can collide with a live one; a 256-bit token cannot. Try again a few times.
	for (let attempt = 0; ; attempt++) {
		const token = options.short ? newShortCode() : newToken();
		const result = db
			.insert(deviceLinks)
			.values({
				id: newId(),
				userId,
				sessionId: options.sessionId ?? null,
				tokenHash: hashToken(token),
				createdAt: now,
				expiresAt: now + options.ttlMs
			})
			.onConflictDoNothing({ target: deviceLinks.tokenHash })
			.run();
		if (result.changes === 1) return token;
		if (attempt === 4) throw new Error('Could not make a unique device link after 5 tries');
	}
}

/**
 * The person a link would sign in (id and name only), if the link is unused and unexpired;
 * otherwise null. Changes nothing, so it is safe for a GET that a chat app may fetch for a
 * preview. The id is for comparing with whoever is signed in already, not for showing.
 */
export function peekDeviceLinkUser(
	db: Db,
	token: string,
	now: number
): { id: string; displayName: string } | null {
	const row = db
		.select({ id: users.id, displayName: users.displayName })
		.from(deviceLinks)
		.innerJoin(users, eq(users.id, deviceLinks.userId))
		.where(
			and(
				eq(deviceLinks.tokenHash, hashOf(token)),
				isNull(deviceLinks.usedAt),
				gt(deviceLinks.expiresAt, now)
			)
		)
		.get();
	return row ?? null;
}

/** The name of the person a link would sign in: `peekDeviceLinkUser`, name only. */
export function peekDeviceLink(db: Db, token: string, now: number): string | null {
	return peekDeviceLinkUser(db, token, now)?.displayName ?? null;
}

/**
 * Uses the link up and returns its person, or null if it was already used, has expired or never
 * existed. One conditional UPDATE, so two devices racing on the same link cannot both win.
 */
export function redeemDeviceLink(db: Db, token: string, now: number): User | null {
	const redeemed = db
		.update(deviceLinks)
		.set({ usedAt: now })
		.where(
			and(
				eq(deviceLinks.tokenHash, hashOf(token)),
				isNull(deviceLinks.usedAt),
				gt(deviceLinks.expiresAt, now)
			)
		)
		.returning({ userId: deviceLinks.userId })
		.get();
	if (!redeemed) return null;
	return db.select().from(users).where(eq(users.id, redeemed.userId)).get() ?? null;
}

/**
 * When the newest still-usable (unused, unexpired) link made by this session was created, or null
 * if there is none. The token itself cannot be returned: only its hash exists.
 */
export function findLiveDeviceLinkForSession(
	db: Db,
	sessionId: string,
	now: number
): { createdAt: number } | null {
	const row = db
		.select({ createdAt: deviceLinks.createdAt })
		.from(deviceLinks)
		.where(
			and(
				eq(deviceLinks.sessionId, sessionId),
				isNull(deviceLinks.usedAt),
				gt(deviceLinks.expiresAt, now)
			)
		)
		.orderBy(desc(deviceLinks.createdAt))
		.limit(1)
		.get();
	return row ?? null;
}
