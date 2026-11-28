// Notification hooks, called by routes straight after a slot or a friend request changes, and the
// one place that reads the server's push settings.
//
// THE CONTRACT of the `notify*` functions: each returns `void` at once and never throws or
// rejects, so callers do not `await` them and a failed notification never fails, or slows, the
// action that caused it. All the work (reading the slot, choosing who is told, talking to the
// push services) starts after the caller has gone on to answer its request; whatever goes wrong
// there is logged with its cause. Who is told what is in `push/slot-events.ts` (friend requests:
// `push/friend-events.ts`).

import { VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY, VAPID_SUBJECT } from '$app/env/private';
import { getDb } from '#lib/server/db/index.ts';
import type { Db } from '#lib/server/db/open.ts';
import {
	announceAccepted,
	announceCancelled,
	announceChatMessage,
	announceClaimed,
	announceJoined,
	announceLeft,
	announceOpened,
	announcePosted,
	announceReleased,
	announceRequested,
	createSender,
	readVapid,
	type Sender
} from '#lib/server/push/index.ts';

export type PushSetup = {
	/** What a browser subscribes with. Not a secret. */
	publicKey: string;
	sender: Sender;
};

let setup: PushSetup | null | undefined;

/**
 * How this server sends notifications, or null when it cannot: the VAPID variables are unset
 * (then nothing is logged: push was never set up here) or wrong (logged once, with the reason).
 * Read on first use and kept.
 */
export function pushSetup(): PushSetup | null {
	if (setup !== undefined) return setup;
	const vapid = readVapid({ VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT });
	if (vapid.ok) {
		setup = { publicKey: vapid.value.publicKey, sender: createSender(vapid.value) };
	} else {
		setup = null;
		if (vapid.error.code !== 'unset') {
			console.error(`[push] Notifications are off: ${vapid.error.message}`);
		}
	}
	return setup;
}

function report(what: string, error: unknown): void {
	console.error(`[push] ${what} notification failed:`, error);
}

/** Runs `announce` once the caller has returned. Returns at once; never throws, never rejects. */
function later(
	what: string,
	announce: (db: Db, sender: Sender, now: number) => Promise<void>
): void {
	try {
		const push = pushSetup();
		if (!push) return;
		setImmediate(() => {
			try {
				announce(getDb(), push.sender, Date.now()).catch((error: unknown) => report(what, error));
			} catch (error) {
				report(what, error);
			}
		});
	} catch (error) {
		report(what, error);
	}
}

/** A new slot is open to its owner's friends. */
export function notifySlotPosted(slotId: string): void {
	later('posted', (db, sender, now) => announcePosted(db, sender, slotId, now));
}

/** A friend claimed the slot. */
export function notifySlotClaimed(slotId: string): void {
	later('claimed', (db, sender, now) => announceClaimed(db, sender, slotId, now));
}

/**
 * `byUserId`, who had claimed the slot, gave it back. `promotedId` is the joiner who has their
 * place now (the call goes on, and the people on it are told so), or `null` when nobody had
 * joined (the slot is open again, and its owner is told that).
 */
export function notifySlotReleased(
	slotId: string,
	byUserId: string,
	promotedId: string | null
): void {
	if (promotedId === null) {
		later('released', (db, sender, now) => announceReleased(db, sender, slotId, byUserId, now));
		return;
	}
	// When it happened: only the people on the call before this are told who went.
	const at = Date.now();
	later('left', (db, sender, now) =>
		announceLeft(db, sender, slotId, { leftId: byUserId, promotedId, at }, now)
	);
}

/**
 * The owner cancelled; `previousClaimerId` is who had claimed it, if anyone, and `joinerIds` who
 * had joined.
 */
export function notifySlotCancelled(
	slotId: string,
	previousClaimerId: string | null,
	joinerIds: string[]
): void {
	later('cancelled', (db, sender, now) =>
		announceCancelled(db, sender, slotId, previousClaimerId, joinerIds, now)
	);
}

/** `byUserId`, the owner or the claimer, opened the call to the friends the two have in common. */
export function notifySlotOpened(slotId: string, byUserId: string): void {
	later('opened', (db, sender, now) => announceOpened(db, sender, slotId, byUserId, now));
}

/** `joinerId` joined the call. */
export function notifySlotJoined(slotId: string, joinerId: string): void {
	later('joined', (db, sender, now) => announceJoined(db, sender, slotId, joinerId, now));
}

/** `leftId`, who had joined the call, left it. */
export function notifySlotLeft(slotId: string, leftId: string): void {
	// When it happened: only the people on the call before this are told who left.
	const at = Date.now();
	later('left', (db, sender, now) =>
		announceLeft(db, sender, slotId, { leftId, promotedId: null, at }, now)
	);
}

/** `authorId` wrote message `messageId` in the chat of the call on this slot. */
export function notifyChatMessage(slotId: string, authorId: string, messageId: string): void {
	later('chat', (db, sender, now) =>
		announceChatMessage(db, sender, slotId, authorId, messageId, now)
	);
}

/** `fromId` asked `toId` to be friends, and the request was stored. */
export function notifyFriendRequest(fromId: string, toId: string): void {
	later('request', (db, sender, now) => announceRequested(db, sender, fromId, toId, now));
}

/** `accepterId` accepted `requesterId`'s request, or asked them back: the two are friends. */
export function notifyRequestAccepted(accepterId: string, requesterId: string): void {
	later('accepted', (db, sender, now) =>
		announceAccepted(db, sender, accepterId, requesterId, now)
	);
}
