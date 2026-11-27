import { and, eq, inArray, isNull, lte, ne } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import {
	deviceLinks,
	pushSubscriptions,
	sessions,
	users,
	type Session,
	type User
} from '#lib/server/db/schema.ts';
import { hashToken, newId, newToken } from '#lib/server/ids.ts';

/** How often a session's `last_seen_at` (and its cookie's expiry) is moved forward. */
export const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Starts a session for `userId` and returns its token, the only copy there will ever be: the
 * database keeps the SHA-256 of it. Put it in the cookie with `setSessionCookie`.
 */
export function createSession(db: Db, userId: string, now: number): string {
	const token = newToken();
	db.insert(sessions)
		.values({
			id: newId(),
			userId,
			tokenHash: hashToken(token),
			createdAt: now,
			lastSeenAt: now
		})
		.run();
	return token;
}

/** The person and session behind a cookie value, or null if it is unknown or revoked. */
export function getUserBySessionToken(
	db: Db,
	token: string
): { user: User; session: Session } | null {
	const row = db
		.select({ user: users, session: sessions })
		.from(sessions)
		.innerJoin(users, eq(users.id, sessions.userId))
		.where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt)))
		.get();
	return row ?? null;
}

/**
 * Records that the session was used, at most once per hour. Returns true when it did, which is
 * the caller's cue to refresh the cookie.
 */
export function touchSession(db: Db, sessionId: string, now: number): boolean {
	const result = db
		.update(sessions)
		.set({ lastSeenAt: now })
		.where(
			and(
				eq(sessions.id, sessionId),
				isNull(sessions.revokedAt),
				lte(sessions.lastSeenAt, now - SESSION_TOUCH_INTERVAL_MS)
			)
		)
		.run();
	return result.changes === 1;
}

/**
 * Signs a device out: the session stops working and its push subscriptions are deleted, so a
 * signed-out device gets no more notifications. The unused sign-in links the session made (the
 * codes in its pages' manifest address) go too: nothing a signed-out browser was given may still
 * sign anybody in. Revoking twice keeps the first time.
 */
export function revokeSession(db: Db, sessionId: string, now: number): void {
	db.transaction((tx) => {
		tx.update(sessions)
			.set({ revokedAt: now })
			.where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)))
			.run();
		tx.delete(pushSubscriptions).where(eq(pushSubscriptions.sessionId, sessionId)).run();
		tx.delete(deviceLinks)
			.where(and(eq(deviceLinks.sessionId, sessionId), isNull(deviceLinks.usedAt)))
			.run();
	});
}

/**
 * Signs a person out everywhere, or everywhere but the session `except`: what a changed or reset
 * password must do, since whoever knew the old one may be signed in somewhere. Each session ends
 * as `revokeSession` ends one: its push subscriptions and the unused sign-in links it made go
 * too. Returns how many sessions were ended. Safe inside the caller's own transaction.
 */
export function revokeAllSessions(
	db: Db,
	userId: string,
	now: number,
	options: { except?: string | null } = {}
): number {
	const except = options.except ?? null;
	return db.transaction((tx) => {
		const ended = tx
			.update(sessions)
			.set({ revokedAt: now })
			.where(
				and(
					eq(sessions.userId, userId),
					isNull(sessions.revokedAt),
					except === null ? undefined : ne(sessions.id, except)
				)
			)
			.returning({ id: sessions.id })
			.all()
			.map((session) => session.id);
		if (ended.length === 0) return 0;
		tx.delete(pushSubscriptions).where(inArray(pushSubscriptions.sessionId, ended)).run();
		tx.delete(deviceLinks)
			.where(and(inArray(deviceLinks.sessionId, ended), isNull(deviceLinks.usedAt)))
			.run();
		return ended.length;
	});
}
