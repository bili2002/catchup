// Notification hooks, called by routes straight after a slot changes. The contract, which the
// push issue keeps when it fills these in: each returns `void` at once and never throws or
// rejects, so callers do not `await` them and a failed notification never fails the action.
// For now they do nothing.

/** A new slot is open to its owner's friends. */
export function notifySlotPosted(slotId: string): void {
	void slotId;
}

/** A friend claimed the slot. */
export function notifySlotClaimed(slotId: string): void {
	void slotId;
}

/** `byUserId`, who had claimed the slot, gave it back. */
export function notifySlotReleased(slotId: string, byUserId: string): void {
	void slotId;
	void byUserId;
}

/** The owner cancelled; `previousClaimerId` is who had claimed it, if anyone. */
export function notifySlotCancelled(slotId: string, previousClaimerId: string | null): void {
	void slotId;
	void previousClaimerId;
}
