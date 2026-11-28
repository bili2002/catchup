// The chat of a catch-up: a few words between the people on its call ("calling in 5"). With
// store.ts, the only code that touches `slot_messages`; every read of it is in this file.
//
// The rules, all of them here:
// - Only the people on the call may read or write, from the claim until the slot ends. Who is on
//   a call comes from `peopleOnCall` (slots/seats.ts) and from nowhere else. Leaving, being
//   unfriended by the owner, a cancel and the end each take the chat away at once.
// - Each person reads from when they came on the call: the owner everything, the claimer and a
//   joiner the messages stamped STRICTLY AFTER their seat's `since`. A message stamped in the very
//   millisecond someone came on counts as written before they did, so they never get it: a tie
//   can only hide a message, never show one. Someone who leaves and joins again starts over at
//   the new join, and does not get back what they could read before, their own messages included.
// - Anyone else gets, from both functions, exactly what a made-up slot id gets: no message, no
//   count, no sign that a chat exists.
// - Messages are plain text, kept as written. A screen must render them as text.
//
// `postMessage` is ONE `immediate` write transaction: nothing can change the seats, or erase the
// chat, between the look and the write. Like the group rules (slots/group.ts) it must be called
// at top level or inside a caller's own `immediate` transaction, never inside a deferred one.

import { and, count, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { storeMessage } from '#lib/server/chat/store.ts';
import type { Db } from '#lib/server/db/open.ts';
import { slotMessages, slots, users } from '#lib/server/db/schema.ts';
import { areFriends } from '#lib/server/friends/index.ts';
import { allow, spent } from '#lib/server/rate-limit.ts';
import { err, ok, type Result } from '#lib/server/result.ts';
import { peopleOnCall, type Seat } from '#lib/server/slots/seats.ts';

const MINUTE_MS = 60 * 1000;

/** The longest message, counted in code points after trimming (as the slot note is counted). */
export const MESSAGE_MAX_LENGTH = 500;
/**
 * The most UTF-16 units of typed text that are looked at as a message at all, before anything is
 * done with it. 500 characters never need more than 1000; the rest allows for space around them.
 */
export const MESSAGE_MAX_TYPED = 2000;
/**
 * How many messages one person may send in a minute, over all catch-ups. `allow()`'s count: a
 * fixed window from the person's first message in it, kept in memory.
 */
export const MESSAGES_PER_MINUTE = 20;
/** How many messages one chat holds. It is a note pad for a call, not a messenger. */
export const MESSAGES_PER_CATCHUP = 200;
/** How many messages `listMessages` gives: the newest ones. */
export const MESSAGES_LISTED = 50;

export type PostMessageErrorCode = 'not_on_call' | 'empty' | 'too_long' | 'too_fast' | 'chat_full';

/** One line of a chat as one person sees it. `at` is UTC epoch milliseconds. */
export type ChatItem =
	| { kind: 'message'; id: string; authorName: string; mine: boolean; body: string; at: number }
	/**
	 * `joinedName` came on the call at this point: they can read the messages below this line and
	 * none of those above it ("«Name» joined and sees messages from here").
	 */
	| { kind: 'joined'; joinedName: string; at: number };

export type Chat = {
	/** The newest messages the viewer may read, oldest first, with the `joined` lines in place. */
	items: ChatItem[];
	/** The other people who can read the chat now, in the order they came on the call. */
	readers: { name: string }[];
};

/**
 * The one answer for anyone who is not on the call, whatever the reason. A fresh object each
 * time: callers own the result they get.
 */
function notOnCall() {
	return err('not_on_call', "That one's gone");
}

function tooLong() {
	return err('too_long', `Keep it to ${MESSAGE_MAX_LENGTH} characters or fewer`);
}

/**
 * Something a person would see: not a space, not a control, format, private-use or unassigned
 * character, not a character that is drawn as nothing (zero-width joiners, variation selectors,
 * fillers, the braille blank U+2800, the object placeholder U+FFFC), and not a mark, which only
 * draws on the letter before it. Text in every script has letters, digits or symbols besides its
 * marks; an accent, a vowel sign or a keycap sent alone has not.
 */
const VISIBLE = /[^\p{Z}\p{C}\p{M}\p{Default_Ignorable_Code_Point}\u2800\uFFFC]/u;

/** What was typed as the message to keep (trimmed, otherwise untouched), or why it cannot be one. */
function checkBody(typed: string): Result<string, 'empty' | 'too_long'> {
	// Before anything is done with it: see `MESSAGE_MAX_TYPED`.
	if (typed.length > MESSAGE_MAX_TYPED) return tooLong();
	const body = typed.trim();
	if (!VISIBLE.test(body)) return err('empty', 'Type a message');
	if ([...body].length > MESSAGE_MAX_LENGTH) return tooLong();
	return ok(body);
}

/**
 * The people who have slot `slotId`'s chat at `now`, in call order; empty when there is none.
 *
 * They are the people on the call (`peopleOnCall`: the slot is claimed) while the slot has not
 * ended, under the tests views.ts makes before it shows anyone a call: the call has a claimer,
 * who is the owner's friend, and a joiner is the owner's friend. Unfriending takes people off a
 * call in its own transaction, so these guard against a friendship ended any other way, and make
 * the chat exist exactly where the slot's page shows a call (`mine-claimed`, `claimed-by-me`,
 * `joined`).
 */
function peopleWithChat(tx: Db, slotId: string, now: number): Seat[] {
	const people = peopleOnCall(tx, slotId);
	const owner = people.find((person) => person.role === 'owner');
	const claimer = people.find((person) => person.role === 'claimer');
	if (!owner || !claimer) return [];
	const slot = tx.select({ endsAt: slots.endsAt }).from(slots).where(eq(slots.id, slotId)).get();
	// Written so that a `now` that is not a time (NaN, or no number at all) ends the chat, as it
	// ends everything the slot rules test in SQL, where `ends_at > NULL` is never true.
	if (!slot || typeof now !== 'number' || !(slot.endsAt > now)) return [];
	if (!areFriends(tx, owner.userId, claimer.userId)) return [];
	return people.filter(
		(person) => person.role !== 'joiner' || areFriends(tx, person.userId, owner.userId)
	);
}

/**
 * `authorId` writes `body` to the chat of slot `slotId`. The text is trimmed and otherwise stored
 * as written: 1 to 500 characters, at least one of them visible. Returns the new message's id.
 *
 * `not_on_call` is the answer for anyone who does not have the chat: no such slot, a slot that is
 * open, cancelled or over, a person who is not on its call or is no longer the owner's friend. It
 * is decided before the text is looked at, so such a person gets it whatever they send, and every
 * other refusal is given only to people on the call:
 * - `empty`, `too_long`: the text;
 * - `chat_full`: the chat holds its 200 messages (all of them, also ones this person cannot read);
 * - `too_fast`: this person has sent 20 in the current minute.
 * Only a message that was written counts toward the minute's 20: not a refused one, and not one
 * whose write failed. (The count is in memory, so a message that a caller's own transaction rolls
 * back afterwards has still been counted.)
 *
 * One `immediate` transaction: call it at top level or inside an `immediate` transaction.
 */
export function postMessage(
	db: Db,
	slotId: string,
	authorId: string,
	body: string,
	now: number
): Result<{ id: string }, PostMessageErrorCode> {
	return db.transaction(
		(tx) => {
			if (!peopleWithChat(tx, slotId, now).some((person) => person.userId === authorId)) {
				return notOnCall();
			}
			const text = checkBody(body);
			if (!text.ok) return text;
			const written = tx
				.select({ n: count() })
				.from(slotMessages)
				.where(eq(slotMessages.slotId, slotId))
				.get();
			if ((written?.n ?? 0) >= MESSAGES_PER_CATCHUP) {
				return err('chat_full', 'This chat is full. Say the rest on the call');
			}
			const limitKey = `chat:${authorId}`;
			if (spent(limitKey, MESSAGES_PER_MINUTE, now)) {
				return err('too_fast', 'Too many messages at once. Try again in a minute');
			}
			const id = storeMessage(tx, { slotId, authorId, body: text.value, at: now });
			// Counted only now that the row is written: a post that fails uses up nothing.
			allow(limitKey, MESSAGES_PER_MINUTE, MINUTE_MS, now);
			return ok({ id });
		},
		{ behavior: 'immediate' }
	);
}

/**
 * The chat of slot `slotId` as `viewerId` may read it, or `null` when they do not have it (see
 * `postMessage`'s `not_on_call`): the caller cannot tell the reasons apart, and should not.
 *
 * `items` are the newest 50 messages the viewer may read, oldest first: all of them for the
 * owner, for anyone else those stamped strictly after they came on the call. Among them, one
 * `joined` line for each other person who came on the call at or after the first listed message,
 * placed so that the messages below it are exactly the ones that person can read (it is last
 * when nothing was written since). `readers` are the other people who have the chat now.
 *
 * Nothing says how many messages there are, or that there are more than the viewer gets.
 *
 * One read transaction: the seats and the messages are those of one moment.
 */
export function listMessages(db: Db, slotId: string, viewerId: string, now: number): Chat | null {
	return db.transaction(
		(tx) => {
			const people = peopleWithChat(tx, slotId, now);
			const viewer = people.find((person) => person.userId === viewerId);
			if (!viewer) return null;

			const messages = tx
				.select({
					id: slotMessages.id,
					authorId: slotMessages.authorId,
					authorName: users.displayName,
					body: slotMessages.body,
					at: slotMessages.createdAt
				})
				.from(slotMessages)
				.innerJoin(users, eq(users.id, slotMessages.authorId))
				.where(
					and(
						eq(slotMessages.slotId, slotId),
						// The owner was on every call this slot has had; and only the current one has
						// messages (see store.ts).
						viewer.role === 'owner' ? undefined : gt(slotMessages.createdAt, viewer.since)
					)
				)
				// Messages of one millisecond in the order they were written.
				.orderBy(desc(slotMessages.createdAt), desc(sql`${slotMessages}.rowid`))
				.limit(MESSAGES_LISTED)
				.all()
				.reverse();

			const others = people.filter((person) => person.userId !== viewerId);
			const names = new Map(
				tx
					.select({ id: users.id, name: users.displayName })
					.from(users)
					.where(
						inArray(
							users.id,
							others.map((person) => person.userId)
						)
					)
					.all()
					.map((person) => [person.id, person.name])
			);
			const nameOf = (person: Seat) => {
				const name = names.get(person.userId);
				// Every seat points at a person (foreign keys), and this is one snapshot.
				if (name === undefined) throw new Error('A person on a call has no user row');
				return name;
			};

			// Someone who came on before the first listed message reads all that is listed: no line.
			// The owner never "joined". The sort is stable: people of one millisecond in call order.
			const first = messages.at(0);
			const joined = others
				.filter((person) => person.role !== 'owner' && first && first.at <= person.since)
				.sort((a, b) => a.since - b.since);

			const items: ChatItem[] = [];
			const lineFor = (person: Seat): ChatItem => ({
				kind: 'joined',
				joinedName: nameOf(person),
				at: person.since
			});
			for (const message of messages) {
				// The same strict comparison that decides what the person reads.
				while (joined.length > 0 && message.at > joined[0].since) {
					items.push(lineFor(joined.shift()!));
				}
				items.push({
					kind: 'message',
					id: message.id,
					authorName: message.authorName,
					mine: message.authorId === viewerId,
					body: message.body,
					at: message.at
				});
			}
			items.push(...joined.map(lineFor));

			return { items, readers: others.map((person) => ({ name: nameOf(person) })) };
		},
		{ behavior: 'deferred' }
	);
}
