// Writing and erasing chat messages. With index.ts (the rules, and every read), the only code
// that touches `slot_messages`.
//
// What holds: a slot has messages only while it is `claimed`. The chat is erased, in the same
// transaction, by whatever ends the call it belonged to: `vacateClaim` when the slot goes back to
// `open` (slots/seats.ts) and `cancelSlot` (slots/actions.ts). A slot that simply ends is kept
// (ended claimed slots are never deleted), so the hourly `cleanUp` erases the chats of ended slots.
//
// This module imports only the schema and the id maker, so slots/seats.ts can use it without a
// cycle. Who may write or read is decided in index.ts.

import { and, eq, exists, lte } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import { slotMessages, slots } from '#lib/server/db/schema.ts';
import { newId } from '#lib/server/ids.ts';

/**
 * Writes one message, stamped `at`, and returns its id. The caller has decided, in the same
 * transaction, that the author may write it and that the text is one to keep.
 */
export function storeMessage(
	tx: Db,
	message: { slotId: string; authorId: string; body: string; at: number }
): string {
	const id = newId();
	tx.insert(slotMessages)
		.values({
			id,
			slotId: message.slotId,
			authorId: message.authorId,
			body: message.body,
			createdAt: message.at
		})
		.run();
	return id;
}

/** Deletes every message of slot `slotId`. Call it inside the transaction that ends the call. */
export function eraseChat(tx: Db, slotId: string): void {
	tx.delete(slotMessages).where(eq(slotMessages.slotId, slotId)).run();
}

/** For the hourly cleanup: deletes every message of every slot that has ended, whatever its status. */
export function eraseEndedChats(tx: Db, now: number): void {
	// Asked of the messages, not of the slots: this table holds only the chats of calls that are
	// on or ended within the hour, while ended slots are kept for good.
	tx.delete(slotMessages)
		.where(
			exists(
				tx
					.select({ id: slots.id })
					.from(slots)
					.where(and(eq(slots.id, slotMessages.slotId), lte(slots.endsAt, now)))
			)
		)
		.run();
}
