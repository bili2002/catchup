// Test data builders shared by Vitest (on `createTestDb()`) and the Playwright seed (`e2e/seed.ts`).
// Not for application code.

import { eq } from 'drizzle-orm';
import { checkUsername } from '#lib/server/accounts/usernames.ts';
import { storeMessage } from '#lib/server/chat/store.ts';
import type { Db } from '#lib/server/db/open.ts';
import {
	passwords,
	slots,
	users,
	type Slot,
	type SlotAudience,
	type SlotStatus,
	type User
} from '#lib/server/db/schema.ts';
import { newId } from '#lib/server/ids.ts';
import { writeAudience } from '#lib/server/slots/audience.ts';
import { seatJoiner } from '#lib/server/slots/seats.ts';
import { createUser, updateProfile } from '#lib/server/users/index.ts';

const HOUR_MS = 60 * 60 * 1000;

/**
 * The one password a fixture person can have. Hashing takes about 0.4 s and is asynchronous, so
 * `insertUser` stores a hash made beforehand instead: `FIXTURE_PASSWORD_HASH` is this password at
 * the current cost (`accounts/hash.spec.ts` fails if it ever stops being so).
 */
export const FIXTURE_PASSWORD = 'correct horse battery';
export const FIXTURE_PASSWORD_HASH =
	'scrypt$131072$8$1$Ga3avOlR9Sd5T_px5jvgqQ$9laFpUv35amfVOCp5ChNy9NThFHX88v9LnwlDyq8k2Q';

/**
 * A person, made through the real `createUser` / `updateProfile`. Throws if they refuse.
 *
 * `username` (checked and normalised as the app does) makes them somebody who can sign in once
 * they also have `password`, which must be `FIXTURE_PASSWORD` and needs a `username`. `isAdmin`
 * makes them the owner. These three are written straight to the tables.
 */
export function insertUser(
	db: Db,
	input: {
		displayName?: string;
		tz?: string;
		phone?: string;
		reachNote?: string;
		username?: string;
		password?: typeof FIXTURE_PASSWORD;
		isAdmin?: boolean;
	} = {},
	now: number = Date.now()
): User {
	if (input.password !== undefined && input.password !== FIXTURE_PASSWORD) {
		throw new Error('A fixture person can only have FIXTURE_PASSWORD as their password');
	}
	if (input.password !== undefined && input.username === undefined) {
		throw new Error('A fixture person with a password needs a username');
	}
	// One transaction: the browser tests' seed writes beside a running server.
	return db.transaction((tx) => {
		const created = createUser(tx, { displayName: input.displayName ?? 'Ana', tz: input.tz }, now);
		if (!created.ok) throw new Error(created.error.message);
		let user = created.value;
		if (input.phone !== undefined || input.reachNote !== undefined) {
			const updated = updateProfile(tx, user.id, {
				phone: input.phone,
				reachNote: input.reachNote
			});
			if (!updated.ok) throw new Error(updated.error.message);
			user = updated.value;
		}
		if (input.username !== undefined || input.isAdmin !== undefined) {
			const username = input.username === undefined ? null : checkUsername(input.username);
			if (username && !username.ok) throw new Error(username.error.message);
			user = tx
				.update(users)
				.set({ username: username?.value ?? null, isAdmin: input.isAdmin ?? false })
				.where(eq(users.id, user.id))
				.returning()
				.get();
		}
		if (input.password !== undefined) {
			tx.insert(passwords)
				.values({ userId: user.id, hash: FIXTURE_PASSWORD_HASH, updatedAt: now })
				.run();
		}
		return user;
	});
}

/**
 * A slot row written straight to the table, so a test can start from any state, including ones
 * the slot rules refuse to create (already ended, already claimed). Defaults: open, starting an
 * hour after `now`, one hour long. Passing `claimedBy` makes it `claimed` unless `status` says
 * otherwise.
 *
 * `joiners` (user ids) are written as its joiner rows, in the order given: the first joined at
 * `now`, the next a millisecond later, and so on. Passing `joiners` makes the slot opened (at
 * `now`) unless `openedAt` says otherwise; `openedAt` alone gives an opened slot nobody joined.
 *
 * `audience` (default all friends) is written as given, its people through `writeAudience`:
 * nothing checks that they are the owner's friends, or that `only` names anybody.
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
		openedAt?: number;
		joiners?: string[];
		audience?: { mode: SlotAudience; userIds: readonly string[] };
	} = {},
	now: number = Date.now()
): Slot {
	const startsAt = input.startsAt ?? now + HOUR_MS;
	const status = input.status ?? (input.claimedBy ? 'claimed' : 'open');
	const joiners = input.joiners ?? [];
	// One transaction: the browser tests' seed writes beside a running server.
	return db.transaction((tx) => {
		const slot = tx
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
				createdAt: now,
				openedAt: input.openedAt ?? (joiners.length > 0 ? now : null),
				audience: input.audience?.mode ?? 'all'
			})
			.returning()
			.get();
		joiners.forEach((userId, index) => seatJoiner(tx, slot.id, userId, now + index));
		writeAudience(tx, slot.id, input.audience?.userIds ?? []);
		return slot;
	});
}

/**
 * A chat message on slot `slotId` by `authorId`, written straight to the table: nothing checks
 * that the author is on the call, the text, or the limits. `at` (default `now`) is its time, so a
 * test can put one before or after the moment someone came on the call. Returns its id.
 */
export function insertMessage(
	db: Db,
	slotId: string,
	authorId: string,
	input: { body?: string; at?: number } = {},
	now: number = Date.now()
): string {
	return storeMessage(db, {
		slotId,
		authorId,
		body: input.body ?? 'Calling in 5',
		at: input.at ?? now
	});
}
