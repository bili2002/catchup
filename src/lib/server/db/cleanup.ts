import { and, eq, isNotNull, lt, lte, or } from 'drizzle-orm';
import { eraseEndedChats } from '#lib/server/chat/store.ts';
import type { Db } from '#lib/server/db/open.ts';
import { deviceLinks, passwordResets, sessions, slots } from '#lib/server/db/schema.ts';
import { forgetUnjoinedOpenings } from '#lib/server/slots/seats.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEVICE_LINK_RETENTION_MS = DAY_MS;
export const PASSWORD_RESET_RETENTION_MS = DAY_MS;
export const REVOKED_SESSION_RETENTION_MS = 30 * DAY_MS;
/** A session unused for this long is over: longer than its cookie (one year) can live. */
export const IDLE_SESSION_RETENTION_MS = 400 * DAY_MS;

/**
 * Deletes what nobody should see or use again:
 * - the chat of every slot that has ended;
 * - slots that ended unclaimed, and cancelled slots past their end (quiet expiry);
 * - device links that expired or were used more than a day ago;
 * - password reset links that expired or were used more than a day ago;
 * - sessions revoked more than 30 days ago, and sessions not used for more than 400 days (their
 *   push subscriptions go with them).
 * Ended **claimed** slots are kept, but one that ended opened to mutual friends with nobody having
 * joined no longer says it was opened. Returns how many rows of each kind went (chat messages are
 * not counted: nothing is to say how much was written).
 */
export function cleanUp(
	db: Db,
	now: number
): { slots: number; deviceLinks: number; passwordResets: number; sessions: number } {
	return db.transaction((tx) => {
		forgetUnjoinedOpenings(tx, now);
		eraseEndedChats(tx, now);
		return {
			slots: tx
				.delete(slots)
				.where(
					and(lte(slots.endsAt, now), or(eq(slots.status, 'open'), eq(slots.status, 'cancelled')))
				)
				.run().changes,
			deviceLinks: tx
				.delete(deviceLinks)
				.where(
					or(
						lt(deviceLinks.expiresAt, now - DEVICE_LINK_RETENTION_MS),
						and(
							isNotNull(deviceLinks.usedAt),
							lt(deviceLinks.usedAt, now - DEVICE_LINK_RETENTION_MS)
						)
					)
				)
				.run().changes,
			passwordResets: tx
				.delete(passwordResets)
				.where(
					or(
						lt(passwordResets.expiresAt, now - PASSWORD_RESET_RETENTION_MS),
						and(
							isNotNull(passwordResets.usedAt),
							lt(passwordResets.usedAt, now - PASSWORD_RESET_RETENTION_MS)
						)
					)
				)
				.run().changes,
			sessions: tx
				.delete(sessions)
				.where(
					or(
						and(
							isNotNull(sessions.revokedAt),
							lt(sessions.revokedAt, now - REVOKED_SESSION_RETENTION_MS)
						),
						lt(sessions.lastSeenAt, now - IDLE_SESSION_RETENTION_MS)
					)
				)
				.run().changes
		};
	});
}
