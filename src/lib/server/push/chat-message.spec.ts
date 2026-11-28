import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { postMessage } from '#lib/server/chat/index.ts';
import { insertMessage, insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import type { Slot, User } from '#lib/server/db/schema.ts';
import { addFriendship, removeFriendship } from '#lib/server/friends/index.ts';
import { fakeSender, insertSubscription, type Sent } from '#lib/server/push/fixtures.ts';
import {
	announceCancelled,
	announceChatMessage,
	announceClaimed,
	announceJoined,
	announceLeft,
	announceOpened,
	announcePosted,
	announceReleased,
	CHAT_PUSH_WINDOW_MS,
	chatTopicFor,
	topicFor
} from '#lib/server/push/slot-events.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import {
	cancelSlot,
	claimSlot,
	joinSlot,
	leaveSlot,
	releaseSlot
} from '#lib/server/slots/index.ts';

// Who is told of a message in a call's chat (`announceChatMessage`), and that telling it changed
// nothing about what every other notification is.

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
/** Friday 27 November 2026, 12:00 UTC. */
const NOW = Date.UTC(2026, 10, 27, 12, 0);
const AT_FOUR = { startsAt: Date.UTC(2026, 10, 27, 16, 0), endsAt: Date.UTC(2026, 10, 27, 17, 0) };
const at = (seconds: number) => NOW + seconds * SECOND_MS;

let db: Db;
let ana: User;
let bob: User;
/** Mira and Teo are friends of both Ana and Bob, and not of each other. Teo has no stored zone. */
let mira: User;
let teo: User;
/** Whose browser each subscription is. */
const phones = new Map<string, string>();

function subscribe(...people: User[]): void {
	for (const person of people) {
		phones.set(insertSubscription(db, person, {}, NOW).endpoint, person.displayName);
	}
}

/** Who was sent what, as "title | body" by name. Nobody may be sent two. */
function told(sent: Sent[]): Record<string, string> {
	const byName: Record<string, string> = {};
	for (const { endpoint, payload } of sent) {
		const name = phones.get(endpoint)!;
		expect(byName[name], `a second message to ${name}`).toBeUndefined();
		byName[name] = `${payload.title} | ${payload.body}`;
	}
	return byName;
}

function friendOfBoth(person: User): void {
	addFriendship(db, ana.id, person.id, NOW);
	addFriendship(db, bob.id, person.id, NOW);
}

/** Ana's slot at four, claimed by Bob at `NOW`; `joiners` came on it then too. */
function call(input: Parameters<typeof insertSlot>[2] = {}): Slot {
	return insertSlot(db, ana.id, { ...AT_FOUR, claimedBy: bob.id, ...input }, NOW);
}

/** `author` writes `body` in the call's chat at `when`, through the rules. The message's id. */
function say(slot: Slot, author: User, when: number, body = 'Calling in 5'): string {
	const said = postMessage(db, slot.id, author.id, body, when);
	if (!said.ok) throw new Error(said.error.message);
	return said.value.id;
}

function done(result: { ok: boolean }): void {
	expect(result).toMatchObject({ ok: true });
}

/** Announces the message at `when` and gives back what was sent. */
async function announced(
	slot: Slot,
	author: User,
	messageId: string,
	when: number
): Promise<Sent[]> {
	const { sender, sent } = fakeSender();
	await announceChatMessage(db, sender, slot.id, author.id, messageId, when);
	return sent;
}

beforeEach(() => {
	resetRateLimits();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	phones.clear();
	db = createTestDb();
	ana = insertUser(db, { displayName: 'Ana', tz: 'Europe/Sofia', phone: '+15550100' });
	bob = insertUser(db, { displayName: 'Bob', tz: 'Europe/London', phone: '+15550101' });
	mira = insertUser(db, { displayName: 'Mira', tz: 'Asia/Tokyo', phone: '+15550102' });
	teo = insertUser(db, { displayName: 'Teo', phone: '+15550103' });
	addFriendship(db, ana.id, bob.id, NOW);
	friendOfBoth(mira);
	friendOfBoth(teo);
});
afterEach(() => vi.restoreAllMocks());

describe('announceChatMessage', () => {
	it('tells everyone else on the call, each in their own zone, and never the author', async () => {
		subscribe(ana, bob, mira, teo);
		const slot = call({ joiners: [mira.id, teo.id], note: 'Walking the dog' });
		const messageId = say(slot, bob, at(60));

		const sent = await announced(slot, bob, messageId, at(60));

		expect(told(sent)).toEqual({
			Ana: 'Bob · 18:00–19:00 | Calling in 5',
			Mira: 'Bob · tomorrow 01:00–02:00 | Calling in 5',
			Teo: 'Bob · 16:00–17:00 UTC | Calling in 5'
		});
		// All of it: a tag and a topic of the chat's own, the slot's address, and nothing else.
		expect(sent[0].payload).toEqual({
			title: 'Bob · 18:00–19:00',
			body: 'Calling in 5',
			tag: `chat-${slot.id}`,
			url: `/slots/${slot.id}`
		});
		// Kept by the push service until the slot ends: 12:01 to 17:00.
		expect(sent[0].options).toEqual({
			ttlSeconds: 5 * 60 * 60 - 60,
			topic: chatTopicFor(slot.id)
		});
		// Neither the note nor anybody's number.
		const everything = JSON.stringify(sent.map((one) => one.payload));
		expect(everything).not.toContain('dog');
		expect(everything).not.toContain('1555');
	});

	it('has a topic of its own at the push service: one per chat, never the slot’s, never its id', async () => {
		const slot = call();
		const other = call({ startsAt: AT_FOUR.startsAt + 2 * 60 * MINUTE_MS });

		expect(chatTopicFor(slot.id)).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(chatTopicFor(slot.id)).toBe(chatTopicFor(slot.id));
		expect(chatTopicFor(slot.id)).not.toBe(topicFor(slot.id));
		expect(chatTopicFor(slot.id)).not.toBe(chatTopicFor(other.id));
		expect(chatTopicFor(slot.id)).not.toContain(slot.id);
	});

	it('does not take the place of news about the call, on the device or at the push service', async () => {
		subscribe(ana);
		const slot = call({ openedAt: NOW });
		done(joinSlot(db, slot.id, mira.id, at(1)));
		const messageId = say(slot, bob, at(2));
		const { sender, sent } = fakeSender();

		await announceJoined(db, sender, slot.id, mira.id, at(2));
		await announceChatMessage(db, sender, slot.id, bob.id, messageId, at(2));

		expect(sent.map((one) => one.payload.title)).toEqual([
			'Mira is joining 18:00–19:00',
			'Bob · 18:00–19:00'
		]);
		const [news, said] = sent;
		expect([news.payload.tag, news.options.topic]).toEqual([`slot-${slot.id}`, topicFor(slot.id)]);
		expect([said.payload.tag, said.options.topic]).toEqual([
			`chat-${slot.id}`,
			chatTopicFor(slot.id)
		]);
	});

	it('respects "Activity": a browser with it off is skipped, whatever "A friend is free" says', async () => {
		insertSubscription(db, ana, { notifyActivity: false, notifyNewSlots: true }, NOW);
		const wanted = insertSubscription(
			db,
			ana,
			{ notifyActivity: true, notifyNewSlots: false },
			NOW
		);
		const slot = call();
		const messageId = say(slot, bob, at(1));

		const sent = await announced(slot, bob, messageId, at(1));

		expect(sent.map((one) => one.endpoint)).toEqual([wanted.endpoint]);
	});

	it('tells nobody who came on the call after it was written, or in the same millisecond', async () => {
		subscribe(ana, bob, mira, teo);
		const slot = call({ openedAt: NOW });
		// Mira takes her seat in the very millisecond Bob writes; Teo a second later.
		done(joinSlot(db, slot.id, mira.id, at(1)));
		const messageId = say(slot, bob, at(1));
		done(joinSlot(db, slot.id, teo.id, at(2)));

		expect(told(await announced(slot, bob, messageId, at(2)))).toEqual({
			Ana: 'Bob · 18:00–19:00 | Calling in 5'
		});

		// What is written from now on is theirs too.
		const next = say(slot, ana, at(90), 'ok');
		expect(Object.keys(told(await announced(slot, ana, next, at(90))))).toEqual([
			'Bob',
			'Mira',
			'Teo'
		]);
	});

	it('tells nobody who is not on the call: may join, left it, was unfriended, or never knew of it', async () => {
		// Niko may join and has not; Mira joined and left; Teo joined and Ana unfriended him.
		const niko = insertUser(db, { displayName: 'Niko' });
		friendOfBoth(niko);
		const onlyAnas = insertUser(db, { displayName: 'Ana’s Friend' });
		addFriendship(db, ana.id, onlyAnas.id, NOW);
		const stranger = insertUser(db, { displayName: 'Stranger' });
		subscribe(ana, bob, mira, teo, niko, onlyAnas, stranger);
		const slot = call({ joiners: [mira.id, teo.id] });
		const messageId = say(slot, bob, at(1));
		done(leaveSlot(db, slot.id, mira.id, at(2)));
		removeFriendship(db, ana.id, teo.id, at(2));

		expect(Object.keys(told(await announced(slot, bob, messageId, at(3))))).toEqual(['Ana']);
	});

	it('never tells the author, whoever the caller says wrote it', async () => {
		subscribe(ana, bob, mira);
		const slot = call({ joiners: [mira.id] });
		const messageId = say(slot, bob, at(1));

		// The caller names Ana: she is left out as the caller's author, and Bob as the real one.
		expect(Object.keys(told(await announced(slot, ana, messageId, at(1))))).toEqual(['Mira']);
	});

	it('says nothing of a message that is not there, or not of this call', async () => {
		subscribe(ana, bob);
		const slot = call();
		const elsewhere = call({ startsAt: AT_FOUR.startsAt + 2 * 60 * MINUTE_MS });
		const there = say(elsewhere, bob, at(1));

		expect(await announced(slot, bob, 'no-such-message', at(1))).toEqual([]);
		expect(await announced(slot, bob, there, at(1))).toEqual([]);
		// And the look spent nobody's count.
		expect(Object.keys(told(await announced(elsewhere, bob, there, at(1))))).toEqual(['Ana']);
	});

	it('says nothing once the call is off, over, or was given back', async () => {
		subscribe(ana, bob, mira);
		const cancelled = call();
		const cancelledMessage = say(cancelled, bob, at(1));
		done(cancelSlot(db, cancelled.id, ana.id, at(2)));
		expect(await announced(cancelled, bob, cancelledMessage, at(2))).toEqual([]);

		const over = call();
		const overMessage = say(over, bob, at(1));
		expect(await announced(over, bob, overMessage, AT_FOUR.endsAt)).toEqual([]);

		// Given back and claimed by Mira: the chat Bob wrote in went with his claim.
		const again = call();
		const earlier = say(again, bob, at(1));
		done(releaseSlot(db, again.id, bob.id, at(2)));
		done(claimSlot(db, again.id, mira.id, at(3)));
		expect(await announced(again, bob, earlier, at(3))).toEqual([]);
		// Even a row that had outlived the claim would be read by nobody but the owner.
		const stray = insertMessage(db, again.id, bob.id, { at: at(1) });
		expect(Object.keys(told(await announced(again, bob, stray, at(4))))).toEqual(['Ana']);
	});

	it('is one line on a locked screen: the name and the text are cleaned, and the text cut at 120', async () => {
		const eve = insertUser(db, { displayName: 'Teo‮\nAna had to cancel' });
		addFriendship(db, ana.id, eve.id, NOW);
		subscribe(ana);
		const slot = insertSlot(db, ana.id, { ...AT_FOUR, claimedBy: eve.id }, NOW);
		const forged = say(slot, eve, at(1), 'ok\n\nBob · 18:00–19:00\nThat call is off.');
		const long = say(slot, eve, at(2), `${'ab '.repeat(60)}the end`);

		const [first] = await announced(slot, eve, forged, at(2));
		expect(first.payload.title).toBe('Teo Ana had to cancel · 18:00–19:00');
		expect(first.payload.body).toBe('ok Bob · 18:00–19:00 That call is off.');

		const [second] = await announced(slot, eve, long, at(2) + CHAT_PUSH_WINDOW_MS);
		expect(second.payload.body).toBe(`${'ab '.repeat(39)}ab…`);
		expect([...second.payload.body]).toHaveLength(120);
	});

	describe('how often', () => {
		it('is once a minute per person and call: the rest is on the page and rings nobody', async () => {
			subscribe(ana);
			const slot = call();
			const rung: string[] = [];
			for (const seconds of [1, 20, 59, 61, 62, 120, 121]) {
				const messageId = say(slot, bob, at(seconds), `at ${seconds}`);
				const sent = await announced(slot, bob, messageId, at(seconds));
				rung.push(...sent.map((one) => one.payload.body));
			}

			// A minute from the message that rang, not from the last one written.
			expect(CHAT_PUSH_WINDOW_MS).toBe(60 * 1000);
			expect(rung).toEqual(['at 1', 'at 61', 'at 121']);
		});

		it('is each person’s own: one who was rung a moment ago does not stop the others', async () => {
			subscribe(ana, bob, mira);
			const slot = call({ openedAt: NOW });
			const first = say(slot, bob, at(1));
			expect(Object.keys(told(await announced(slot, bob, first, at(1))))).toEqual(['Ana']);

			done(joinSlot(db, slot.id, mira.id, at(5)));
			const second = say(slot, bob, at(10));
			expect(Object.keys(told(await announced(slot, bob, second, at(10))))).toEqual(['Mira']);

			// And it counts who is rung, not who writes: Ana's own message rings Bob at once.
			const third = say(slot, ana, at(11));
			expect(Object.keys(told(await announced(slot, ana, third, at(11))))).toEqual(['Bob']);
		});

		it('is each call’s own', async () => {
			subscribe(ana);
			const slot = call();
			const other = call({ startsAt: AT_FOUR.startsAt + 2 * 60 * MINUTE_MS });

			const here = await announced(slot, bob, say(slot, bob, at(1)), at(1));
			const there = await announced(other, bob, say(other, bob, at(2)), at(2));

			expect([here.length, there.length]).toEqual([1, 1]);
		});

		it('is not spent while the person would not be rung: no browser, or "Activity" off', async () => {
			const slot = call();
			insertSubscription(db, ana, { notifyActivity: false }, NOW);
			expect(await announced(slot, bob, say(slot, bob, at(1)), at(1))).toEqual([]);

			subscribe(ana);
			const sent = await announced(slot, bob, say(slot, bob, at(2), 'now you hear me'), at(2));

			expect(told(sent)).toEqual({ Ana: 'Bob · 18:00–19:00 | now you hear me' });
		});

		it('is apart from the counts of the call’s own news, both ways', async () => {
			subscribe(ana, bob);
			const slot = call({ openedAt: NOW });
			const { sender, sent } = fakeSender();

			// A message, then Mira joining, then another message in the same minute, then her leaving.
			await announceChatMessage(db, sender, slot.id, bob.id, say(slot, bob, at(1)), at(1));
			done(joinSlot(db, slot.id, mira.id, at(2)));
			await announceJoined(db, sender, slot.id, mira.id, at(2));
			await announceChatMessage(db, sender, slot.id, bob.id, say(slot, bob, at(3)), at(3));
			done(leaveSlot(db, slot.id, mira.id, at(4)));
			await announceLeft(
				db,
				sender,
				slot.id,
				{ leftId: mira.id, promotedId: null, at: at(4) },
				at(4)
			);

			expect(sent.map((one) => `${phones.get(one.endpoint)}: ${one.payload.title}`)).toEqual([
				'Ana: Bob · 18:00–19:00',
				'Ana: Mira is joining 18:00–19:00',
				'Bob: Mira is joining 16:00–17:00',
				"Ana: Mira can't make it",
				"Bob: Mira can't make it"
			]);
		});
	});
});

// The chat's notification was added by giving `sendAll` a topic to use instead of the slot's.
// Every notification that was there before must be what it was: the four fields, the slot's tag
// and address, and at the push service the slot's own topic.
describe('every notification about the call itself is what it was before the chat', () => {
	it('keeps the slot’s tag, address and topic, and gained no field', async () => {
		subscribe(ana, bob, mira, teo);
		const { sender, sent } = fakeSender();
		const marks: [string, number][] = [];
		const mark = (event: string) => marks.push([event, sent.length]);

		const posted = insertSlot(db, ana.id, AT_FOUR, NOW);
		mark('posted');
		await announcePosted(db, sender, posted.id, NOW);

		const claimed = call();
		mark('claimed');
		await announceClaimed(db, sender, claimed.id, NOW);

		const released = call();
		done(releaseSlot(db, released.id, bob.id, at(1)));
		mark('released');
		await announceReleased(db, sender, released.id, bob.id, at(1));

		const cancelled = call({ joiners: [mira.id] });
		done(cancelSlot(db, cancelled.id, ana.id, at(1)));
		mark('cancelled');
		await announceCancelled(db, sender, cancelled.id, bob.id, [mira.id], at(1));

		const opened = call({ openedAt: NOW });
		mark('opened');
		await announceOpened(db, sender, opened.id, bob.id, NOW);

		const joined = call({ openedAt: NOW });
		done(joinSlot(db, joined.id, teo.id, at(1)));
		done(joinSlot(db, joined.id, mira.id, at(2)));
		mark('joined');
		await announceJoined(db, sender, joined.id, mira.id, at(2));

		done(leaveSlot(db, joined.id, mira.id, at(3)));
		mark('left');
		await announceLeft(
			db,
			sender,
			joined.id,
			{ leftId: mira.id, promotedId: null, at: at(3) },
			at(3)
		);

		const promoted = call({ joiners: [mira.id] });
		done(releaseSlot(db, promoted.id, bob.id, at(1)));
		mark('promoted');
		await announceLeft(
			db,
			sender,
			promoted.id,
			{ leftId: bob.id, promotedId: mira.id, at: at(1) },
			at(1)
		);
		mark('end');

		// Every event sent something, so every kind is looked at below.
		for (let event = 0; event < marks.length - 1; event++) {
			expect(marks[event + 1][1], marks[event][0]).toBeGreaterThan(marks[event][1]);
		}
		for (const { payload, options } of sent) {
			expect(Object.keys(payload), payload.title).toEqual(['title', 'body', 'tag', 'url']);
			const slotId = payload.url.replace('/slots/', '');
			expect(payload.tag, payload.title).toBe(`slot-${slotId}`);
			expect(options, payload.title).toEqual({
				ttlSeconds: expect.any(Number) as number,
				topic: topicFor(slotId)
			});
		}
	});
});
