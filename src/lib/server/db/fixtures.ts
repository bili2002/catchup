// Test data builders shared by Vitest (on `createTestDb()`) and the Playwright seed (`e2e/seed.ts`).
// Not for application code.

import type { Db } from '#lib/server/db/open.ts';
import { slots, type Slot, type SlotStatus, type User } from '#lib/server/db/schema.ts';
import { newId } from '#lib/server/ids.ts';
import { createUser, updateProfile } from '#lib/server/users/index.ts';

const HOUR_MS = 60 * 60 * 1000;

/** A person, made through the real `createUser` / `updateProfile`. Throws if they refuse. */
export function insertUser(
	db: Db,
	input: { displayName?: string; tz?: string; phone?: string; reachNote?: string } = {},
	now: number = Date.now()
): User {
	const created = createUser(db, { displayName: input.displayName ?? 'Ana', tz: input.tz }, now);
	if (!created.ok) throw new Error(created.error.message);
	if (input.phone === undefined && input.reachNote === undefined) return created.value;
	const updated = updateProfile(db, created.value.id, {
		phone: input.phone,
		reachNote: input.reachNote
	});
	if (!updated.ok) throw new Error(updated.error.message);
	return updated.value;
}

/**
 * A slot row written straight to the table, so a test can start from any state, including ones
 * the slot rules refuse to create (already ended, already claimed). Defaults: open, starting an
 * hour after `now`, one hour long. Passing `claimedBy` makes it `claimed` unless `status` says
 * otherwise.
 */
export function insertSlot(
	db: Db,
	ownerId: string,
	input: {
		startsAt?: number;
		endsAt?: number;
		note?: string;
		status?: SlotStatus;
		claimedBy?: string;
		releasedBy?: string;
	} = {},
	now: number = Date.now()
): Slot {
	const startsAt = input.startsAt ?? now + HOUR_MS;
	const status = input.status ?? (input.claimedBy ? 'claimed' : 'open');
	return db
		.insert(slots)
		.values({
			id: newId(),
			ownerId,
			startsAt,
			endsAt: input.endsAt ?? startsAt + HOUR_MS,
			note: input.note ?? null,
			status,
			claimedBy: input.claimedBy ?? null,
			claimedAt: input.claimedBy ? now : null,
			releasedBy: input.releasedBy ?? null,
			cancelledAt: status === 'cancelled' ? now : null,
			createdAt: now
		})
		.returning()
		.get();
}
