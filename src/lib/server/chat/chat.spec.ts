import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
	listMessages,
	MESSAGE_MAX_LENGTH,
	MESSAGE_MAX_TYPED,
	MESSAGES_LISTED,
	MESSAGES_PER_CATCHUP,
	MESSAGES_PER_MINUTE,
	postMessage,
	type Chat
} from '#lib/server/chat/index.ts';
import { cleanUp } from '#lib/server/db/cleanup.ts';
import { insertMessage, insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { slots, users, type Slot, type User } from '#lib/server/db/schema.ts';
import { addFriendship, removeFriendship } from '#lib/server/friends/index.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import {
	cancelSlot,
	claimSlot,
	closeToMutuals,
	getSlotForViewer,
	joinSlot,
	leaveSlot,
	listFeed,
	openToMutuals,
	releaseSlot
} from '#lib/server/slots/index.ts';
import { peopleOnCall } from '#lib/server/slots/seats.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

beforeEach(() => resetRateLimits());

/**
 * Ana, Bob, Mira and Niko are all friends with each other; Teo is nobody's friend. Ana has a slot
 * that starts in an hour and lasts an hour.
 */
function world(db: Db) {
	const [ana, bob, mira, niko, teo] = ['Ana', 'Bob', 'Mira', 'Niko', 'Teo'].map((displayName) =>
		insertUser(db, { displayName }, NOW)
	);
	const circle = [ana, bob, mira, niko];
	for (const [i, a] of circle.entries()) {
		for (const b of circle.slice(i + 1)) addFriendship(db, a.id, b.id, NOW);
	}
	const slot = insertSlot(db, ana.id, {}, NOW);
	return { ana, bob, mira, niko, teo, slot };
}

/** Fails the test when a rule that should have worked did not. */
function done<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
	if (!result.ok) throw new Error(`refused: ${result.error.message}`);
	return result.value;
}

/** Ana's slot, claimed by Bob at NOW + 1 s and opened to their mutual friends at NOW + 2 s. */
function openedCall(db: Db) {
	const people = world(db);
	done(claimSlot(db, people.slot.id, people.bob.id, NOW + SECOND));
	done(openToMutuals(db, people.slot.id, people.ana.id, NOW + 2 * SECOND));
	return people;
}

function say(db: Db, slot: Slot, author: User, body: string, now: number): string {
	return done(postMessage(db, slot.id, author.id, body, now)).id;
}

/** A chat as lines of text: "Ana: hello", "me: hello", "[Mira joined]". */
function lines(chat: Chat | null): string[] | null {
	return (
		chat?.items.map((item) =>
			item.kind === 'joined'
				? `[${item.joinedName} joined]`
				: `${item.mine ? 'me' : item.authorName}: ${item.body}`
		) ?? null
	);
}

function read(db: Db, slot: Slot, viewer: User, now: number): string[] | null {
	return lines(listMessages(db, slot.id, viewer.id, now));
}

function storedCount(db: Db, slotId: string): number {
	return db.get<{ n: number }>(
		sql`select count(*) as n from slot_messages where slot_id = ${slotId}`
	).n;
}

describe('postMessage', () => {
	it('stores what a person on the call writes, trimmed and otherwise as written', () => {
		const db = createTestDb();
		const { ana, bob, slot } = openedCall(db);
		const written = [
			'Calling in 5',
			'<b>not</b> <script>alert(1)</script> & "quoted"',
			'two\nlines\tand a tab',
			'a\u0000b',
			'\u202Ereversed\u202C',
			'👨\u200D👩\u200D👧 see you',
			"Robert'); DROP TABLE slot_messages;--"
		];

		const ids = written.map((body, i) =>
			say(db, slot, i % 2 ? ana : bob, ` \n ${body}\t `, NOW + (3 + i) * SECOND)
		);

		expect(new Set(ids).size).toBe(written.length);
		for (const id of ids) expect(id).toMatch(/^[\w-]{22}$/);
		expect(
			db.all(sql`select id, slot_id, body, created_at from slot_messages order by created_at`)
		).toEqual(
			written.map((body, i) => ({
				id: ids[i],
				slot_id: slot.id,
				body,
				created_at: NOW + (3 + i) * SECOND
			}))
		);
	});

	it('takes 1 to 500 characters, counted as people count them', () => {
		const db = createTestDb();
		const { bob, slot } = openedCall(db);
		const post = (body: string) => postMessage(db, slot.id, bob.id, body, NOW + MINUTE);
		expect(MESSAGE_MAX_LENGTH).toBe(500);

		expect(post('k').ok).toBe(true);
		expect(post('x'.repeat(500)).ok).toBe(true);
		// An emoji is one character, though it is two units of the string.
		expect(post('👍'.repeat(500)).ok).toBe(true);
		expect(post(`  ${'x'.repeat(500)}  `).ok).toBe(true);
		expect(post('x'.repeat(501))).toEqual({
			ok: false,
			error: { code: 'too_long', message: 'Keep it to 500 characters or fewer' }
		});
		expect(post('👍'.repeat(501))).toMatchObject({ error: { code: 'too_long' } });
		expect(storedCount(db, slot.id)).toBe(4);
	});

	it('does not look at text longer than the typed cap, however it would trim', () => {
		const db = createTestDb();
		const { bob, slot } = openedCall(db);
		expect(MESSAGE_MAX_TYPED).toBe(2000);

		expect(postMessage(db, slot.id, bob.id, `ok${' '.repeat(1998)}`, NOW + MINUTE).ok).toBe(true);
		expect(postMessage(db, slot.id, bob.id, `ok${' '.repeat(1999)}`, NOW + MINUTE)).toMatchObject({
			error: { code: 'too_long' }
		});
		expect(postMessage(db, slot.id, bob.id, ' '.repeat(600_000), NOW + MINUTE)).toMatchObject({
			error: { code: 'too_long' }
		});
	});

	it('refuses text with nothing in it to see', () => {
		const db = createTestDb();
		const { bob, slot } = openedCall(db);
		const nothing = [
			'',
			'   ',
			'\n\t\r',
			'\u00A0\u2003',
			'\u0000\u0001\u007F',
			'\u200B\u200D\u2060',
			'\uFEFF',
			'\u3164',
			'\uFE0F',
			' \u200B \u0000 ',
			// A format, a private-use and an unassigned character that are none of the above.
			'\uFFF9',
			'\uE000',
			'\u0378',
			// Drawn as a blank: the braille blank and the object placeholder.
			'\u2800',
			'\uFFFC',
			// Marks with no letter to sit on: an accent, a keycap, a vowel sign.
			'\u0301',
			'\u20E3',
			'\u0489',
			'\u093E',
			' \u0301\u2800\u200B '
		];

		for (const body of nothing) {
			expect(postMessage(db, slot.id, bob.id, body, NOW + MINUTE), JSON.stringify(body)).toEqual({
				ok: false,
				error: { code: 'empty', message: 'Type a message' }
			});
		}
		expect(storedCount(db, slot.id)).toBe(0);
		// One visible character among them is a message, kept with the rest as written.
		say(db, slot, bob, '\u200B.\u200B', NOW + MINUTE);
		expect(read(db, slot, bob, NOW + MINUTE)).toEqual(['me: \u200B.\u200B']);
	});

	it('takes ordinary text in any script, marks and all, and emoji', () => {
		const db = createTestDb();
		const { ana, bob, slot } = openedCall(db);
		const written = [
			'ok',
			'?',
			'7',
			'Zdravo, zvoni\u0161',
			// Typed decomposed: each accent is a mark of its own after its letter.
			'Vie\u0323\u0302t Nam, to\u0302i go\u0323i nhe\u0301',
			'e\u0301',
			'\u0417\u0434\u0440\u0430\u0432\u0435\u0439',
			'\u0928\u092E\u0938\u094D\u0924\u0947',
			'\u0E2A\u0E27\u0E31\u0E2A\u0E14\u0E35',
			'\u0645\u0631\u062D\u0628\u064B\u0627',
			'\u05E9\u05C1\u05B8\u05DC\u05D5\u05B9\u05DD',
			'\u4F60\u597D',
			'\uC548\uB155',
			'\u{1F44D}',
			'\u{1F468}\u200D\u{1F469}\u200D\u{1F467}',
			'1\uFE0F\u20E3',
			'\u{1F1E7}\u{1F1EC}',
			'\u2764\uFE0F',
			'\u2800.'
		];

		const ids = written.map((body, i) =>
			say(db, slot, i % 2 ? ana : bob, body, NOW + MINUTE + i * 4 * SECOND)
		);

		expect(ids).toHaveLength(written.length);
		expect(
			db
				.all<{ body: string }>(sql`select body from slot_messages order by created_at`)
				.map((row) => row.body)
		).toEqual(written);
	});

	it('does not count a message that could not be written toward the minute', () => {
		const db = createTestDb();
		const { bob, slot } = openedCall(db);
		const start = NOW + MINUTE;
		// The table refuses every row, as a full disk would: the write fails and is rolled back.
		db.run(
			sql`create trigger refuse_messages before insert on slot_messages begin select raise(abort, 'no room'); end`
		);
		for (let i = 0; i < 30; i++) {
			expect(() => postMessage(db, slot.id, bob.id, 'lost', start)).toThrow('no room');
		}
		db.run(sql`drop trigger refuse_messages`);
		expect(storedCount(db, slot.id)).toBe(0);

		// All 20 of the minute are still Bob's, and the 21st is not.
		for (let i = 0; i < 20; i++) say(db, slot, bob, `message ${i}`, start + i);
		expect(postMessage(db, slot.id, bob.id, 'one more', start + 20)).toMatchObject({
			error: { code: 'too_fast' }
		});
		expect(storedCount(db, slot.id)).toBe(20);
	});

	it('lets one person send 20 in a minute, over all their catch-ups', () => {
		const db = createTestDb();
		const { ana, bob, mira, slot } = openedCall(db);
		const other = insertSlot(db, mira.id, { claimedBy: bob.id }, NOW);
		const start = NOW + MINUTE;
		expect(MESSAGES_PER_MINUTE).toBe(20);

		// Refused text is not a message: it uses up nothing.
		for (let i = 0; i < 30; i++) postMessage(db, slot.id, bob.id, '  ', start);
		for (let i = 0; i < 20; i++) {
			say(db, i % 2 ? slot : other, bob, `message ${i}`, start + i * SECOND);
		}

		expect(postMessage(db, slot.id, bob.id, 'one more', start + 30 * SECOND)).toEqual({
			ok: false,
			error: { code: 'too_fast', message: 'Too many messages at once. Try again in a minute' }
		});
		expect(postMessage(db, other.id, bob.id, 'one more', start + MINUTE - 1)).toMatchObject({
			error: { code: 'too_fast' }
		});
		// It is Bob's limit, not the chat's.
		say(db, slot, ana, 'still here', start + 30 * SECOND);
		// The minute started at Bob's first message.
		say(db, slot, bob, 'back', start + MINUTE);
		expect(storedCount(db, slot.id) + storedCount(db, other.id)).toBe(22);
	});

	it('holds 200 messages per catch-up, and starts again when the slot is claimed again', () => {
		const db = createTestDb();
		const { ana, bob, mira, slot } = openedCall(db);
		expect(MESSAGES_PER_CATCHUP).toBe(200);
		// Written straight to the table: the minute's limit is not what is tested here.
		for (let i = 0; i < 199; i++) {
			insertMessage(db, slot.id, i % 2 ? ana.id : bob.id, { at: NOW + 3 * SECOND + i }, NOW);
		}
		const later = NOW + 10 * MINUTE;

		say(db, slot, bob, 'the 200th', later);
		const full = {
			ok: false,
			error: { code: 'chat_full', message: 'This chat is full. Say the rest on the call' }
		};
		expect(postMessage(db, slot.id, bob.id, 'the 201st', later)).toEqual(full);
		expect(postMessage(db, slot.id, ana.id, 'the 201st', later)).toEqual(full);
		expect(storedCount(db, slot.id)).toBe(200);
		// A full chat does not use up the minute's limit either.
		for (let i = 0; i < 30; i++) postMessage(db, slot.id, bob.id, 'again', later);
		const other = insertSlot(db, mira.id, { claimedBy: bob.id }, NOW);
		for (let i = 0; i < 19; i++) say(db, other, bob, 'elsewhere', later);

		// Given back and claimed again: a new chat, counted from nothing.
		done(releaseSlot(db, slot.id, bob.id, later + MINUTE));
		done(claimSlot(db, slot.id, mira.id, later + 2 * MINUTE));
		say(db, slot, mira, 'hello', later + 3 * MINUTE);
		expect(storedCount(db, slot.id)).toBe(1);
	});
});

describe('who has the chat', () => {
	/** Exactly what a made-up slot id answers, for any text at all. */
	function expectNothing(db: Db, slotId: string, person: User, now: number) {
		expect(listMessages(db, slotId, person.id, now)).toBeNull();
		for (const body of ['hello', '', '   ', 'x'.repeat(501), 'x'.repeat(5000)]) {
			const answer = postMessage(db, slotId, person.id, body, now);
			expect(answer).toEqual(postMessage(db, 'no-such-slot', person.id, body, now));
			expect(answer).toEqual({
				ok: false,
				error: { code: 'not_on_call', message: "That one's gone" }
			});
		}
	}

	it('is the owner, the claimer and the joiners, and nobody else among the owner’s friends', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, teo, slot } = openedCall(db);
		done(joinSlot(db, slot.id, mira.id, NOW + 3 * SECOND));
		addFriendship(db, teo.id, ana.id, NOW);
		const now = NOW + MINUTE;
		say(db, slot, ana, 'from Ana', now);
		say(db, slot, bob, 'from Bob', now + 1);
		say(db, slot, mira, 'from Mira', now + 2);
		const before = storedCount(db, slot.id);

		expect(read(db, slot, ana, now + 3)).toEqual([
			'me: from Ana',
			'Bob: from Bob',
			'Mira: from Mira'
		]);
		expect(read(db, slot, bob, now + 3)).toEqual([
			'Ana: from Ana',
			'me: from Bob',
			'Mira: from Mira'
		]);
		expect(read(db, slot, mira, now + 3)).toEqual([
			'Ana: from Ana',
			'Bob: from Bob',
			'me: from Mira'
		]);
		// Niko could join (a friend of both) and has not; Teo is a friend of the owner only.
		expect(getSlotForViewer(db, slot.id, niko.id, now)?.view).toBe('joinable');
		expect(getSlotForViewer(db, slot.id, teo.id, now)?.view).toBe('taken');
		expectNothing(db, slot.id, niko, now + 3);
		expectNothing(db, slot.id, teo, now + 3);
		expect(storedCount(db, slot.id)).toBe(before);
	});

	it('is nobody for a stranger, a made-up slot, and a friend when every seat is taken', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, teo, slot } = openedCall(db);
		// Two more mutual friends fill the call: owner, claimer and four joiners.
		const more = ['Mira', 'Niko'].map((displayName) => insertUser(db, { displayName }, NOW));
		for (const person of more) {
			for (const friend of [ana, bob, mira, niko]) addFriendship(db, person.id, friend.id, NOW);
		}
		const late = insertUser(db, { displayName: 'Teo' }, NOW);
		addFriendship(db, late.id, ana.id, NOW);
		addFriendship(db, late.id, bob.id, NOW);
		for (const [i, joiner] of [mira, niko, ...more].entries()) {
			done(joinSlot(db, slot.id, joiner.id, NOW + (3 + i) * SECOND));
		}
		say(db, slot, ana, 'full house', NOW + MINUTE);

		expect(joinSlot(db, slot.id, late.id, NOW + MINUTE)).toMatchObject({ error: { code: 'full' } });
		expectNothing(db, slot.id, late, NOW + MINUTE);
		expectNothing(db, slot.id, teo, NOW + MINUTE);
		expectNothing(db, 'no-such-slot', ana, NOW + MINUTE);
		expect(listMessages(db, slot.id, more[1].id, NOW + MINUTE)?.readers).toHaveLength(5);
	});

	it('is nobody while the slot is open, the owner included', () => {
		const db = createTestDb();
		const { ana, bob, slot } = world(db);

		expectNothing(db, slot.id, ana, NOW + SECOND);
		expectNothing(db, slot.id, bob, NOW + SECOND);
		expect(storedCount(db, slot.id)).toBe(0);
	});

	it('ends when the slot ends, for everyone on the call', () => {
		const db = createTestDb();
		const { ana, bob, mira, slot } = openedCall(db);
		done(joinSlot(db, slot.id, mira.id, NOW + 3 * SECOND));
		say(db, slot, ana, 'last words', slot.endsAt - 1);

		for (const person of [ana, bob, mira]) {
			expect(read(db, slot, person, slot.endsAt - 1)).toHaveLength(1);
			// Over at `ends_at` itself, as the slot rules have it.
			expectNothing(db, slot.id, person, slot.endsAt);
			expectNothing(db, slot.id, person, slot.endsAt + HOUR);
		}
		// The rows wait for the hourly cleanup, which nothing above can read.
		expect(storedCount(db, slot.id)).toBe(1);
		cleanUp(db, slot.endsAt);
		expect(storedCount(db, slot.id)).toBe(0);
	});

	it('is nobody when the time given is not a time', () => {
		const db = createTestDb();
		const { ana, bob, slot } = openedCall(db);
		say(db, slot, ana, 'hello', NOW + MINUTE);

		for (const now of [NaN, undefined as unknown as number, null as unknown as number]) {
			expect(listMessages(db, slot.id, ana.id, now)).toBeNull();
			expect(listMessages(db, slot.id, bob.id, now)).toBeNull();
			expect(postMessage(db, slot.id, bob.id, 'when?', now)).toEqual(
				postMessage(db, 'no-such-slot', bob.id, 'when?', now)
			);
		}
		expect(storedCount(db, slot.id)).toBe(1);
	});

	it('is nobody for a seat the rules would not have given', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = world(db);
		// Written straight to the tables, as no rule would: a claimer and a joiner who are not the
		// owner's friends, and a call whose claimer is gone.
		const strangerClaimed = insertSlot(db, ana.id, { claimedBy: teo.id, joiners: [mira.id] }, NOW);
		const strangerJoined = insertSlot(db, bob.id, { claimedBy: ana.id, joiners: [teo.id] }, NOW);
		const claimerGone = insertSlot(db, mira.id, { claimedBy: bob.id, joiners: [ana.id] }, NOW);
		db.update(slots).set({ claimedBy: null }).where(eq(slots.id, claimerGone.id)).run();
		for (const slot of [strangerClaimed, strangerJoined, claimerGone]) {
			insertMessage(db, slot.id, slot.ownerId, { at: NOW + SECOND }, NOW);
		}
		const now = NOW + MINUTE;

		// Neither of two people who are not friends has a call (the owner's page shows none).
		for (const person of [ana, teo, mira]) expectNothing(db, strangerClaimed.id, person, now);
		// The joiner who is not the owner's friend is left out, and is not named as a reader.
		expectNothing(db, strangerJoined.id, teo, now);
		expect(listMessages(db, strangerJoined.id, bob.id, now)?.readers).toEqual([{ name: 'Ana' }]);
		expect(listMessages(db, strangerJoined.id, ana.id, now)?.readers).toEqual([{ name: 'Bob' }]);
		// No claimer, no call.
		for (const person of [mira, ana, bob]) expectNothing(db, claimerGone.id, person, now);
	});

	it('changes nothing in the feed or on the slot page, for anyone', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, teo, slot } = openedCall(db);
		done(joinSlot(db, slot.id, mira.id, NOW + 3 * SECOND));
		const friendOfOwner = insertUser(db, { displayName: 'Teo' }, NOW);
		addFriendship(db, friendOfOwner.id, ana.id, NOW);
		const everyone = [ana, bob, mira, niko, friendOfOwner, teo];
		const now = NOW + MINUTE;
		const seen = () =>
			everyone.map((person) => ({
				feed: listFeed(db, person.id, now),
				page: getSlotForViewer(db, slot.id, person.id, now)
			}));
		const before = seen();
		expect(before.map(({ page }) => page?.view ?? null)).toEqual([
			'mine-claimed',
			'claimed-by-me',
			'joined',
			'joinable',
			'taken',
			null
		]);

		say(db, slot, ana, 'a long and distinctive message', NOW + 30 * SECOND);
		say(db, slot, mira, 'another one', NOW + 31 * SECOND);

		expect(seen()).toEqual(before);
		expect(JSON.stringify(seen())).not.toMatch(/distinctive|another one/);
	});
});

describe('what each person reads', () => {
	it('is everything for the owner, from the claim for the claimer, from the join for a joiner', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, slot } = openedCall(db);
		say(db, slot, ana, 'one', NOW + 10 * SECOND);
		done(joinSlot(db, slot.id, mira.id, NOW + 20 * SECOND));
		say(db, slot, bob, 'two', NOW + 30 * SECOND);
		done(joinSlot(db, slot.id, niko.id, NOW + 40 * SECOND));
		say(db, slot, mira, 'three', NOW + 50 * SECOND);
		const now = NOW + MINUTE;

		expect(read(db, slot, ana, now)).toEqual([
			'me: one',
			'[Mira joined]',
			'Bob: two',
			'[Niko joined]',
			'Mira: three'
		]);
		expect(read(db, slot, bob, now)).toEqual([
			'Ana: one',
			'[Mira joined]',
			'me: two',
			'[Niko joined]',
			'Mira: three'
		]);
		// Mira came on before everything she can read: no line for herself. Niko joined after.
		expect(read(db, slot, mira, now)).toEqual(['Bob: two', '[Niko joined]', 'me: three']);
		// Niko can read everything he is given, so nobody's joining is marked for him.
		expect(read(db, slot, niko, now)).toEqual(['Mira: three']);
	});

	it('gives each item its fields and nothing else: no ids of people, no counts', () => {
		const db = createTestDb();
		const { ana, bob, mira, slot } = openedCall(db);
		const first = say(db, slot, ana, 'one', NOW + 10 * SECOND);
		done(joinSlot(db, slot.id, mira.id, NOW + 20 * SECOND));
		const second = say(db, slot, mira, 'two', NOW + 30 * SECOND);

		expect(listMessages(db, slot.id, bob.id, NOW + MINUTE)).toEqual({
			items: [
				{
					kind: 'message',
					id: first,
					authorName: 'Ana',
					mine: false,
					body: 'one',
					at: NOW + 10 * SECOND
				},
				{ kind: 'joined', joinedName: 'Mira', at: NOW + 20 * SECOND },
				{
					kind: 'message',
					id: second,
					authorName: 'Mira',
					mine: false,
					body: 'two',
					at: NOW + 30 * SECOND
				}
			],
			readers: [{ name: 'Ana' }, { name: 'Mira' }]
		});
		expect(listMessages(db, slot.id, mira.id, NOW + MINUTE)).toEqual({
			items: [
				{
					kind: 'message',
					id: second,
					authorName: 'Mira',
					mine: true,
					body: 'two',
					at: NOW + 30 * SECOND
				}
			],
			readers: [{ name: 'Ana' }, { name: 'Bob' }]
		});
		const everything = JSON.stringify(
			[ana, bob, mira].map((p) => listMessages(db, slot.id, p.id, NOW + MINUTE))
		);
		for (const person of [ana, bob, mira]) expect(everything).not.toContain(person.id);
	});

	it('treats a message of the very millisecond someone came on as written before they did', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, slot } = world(db);
		const claimed = NOW + SECOND;
		done(claimSlot(db, slot.id, bob.id, claimed));
		say(db, slot, ana, 'same millisecond as the claim', claimed);
		say(db, slot, ana, 'a millisecond later', claimed + 1);
		done(openToMutuals(db, slot.id, ana.id, claimed + 2));
		const joined = NOW + MINUTE;
		// Written before the join, and after it, within one millisecond: neither is Mira's.
		say(db, slot, bob, 'just before Mira', joined);
		done(joinSlot(db, slot.id, mira.id, joined));
		say(db, slot, bob, 'just after Mira', joined);
		// Her own, too: a tie only ever hides.
		say(db, slot, mira, 'my first', joined);
		say(db, slot, mira, 'my second', joined + 1);
		done(joinSlot(db, slot.id, niko.id, joined + 1));
		const now = joined + SECOND;

		expect(read(db, slot, bob, now)).toEqual([
			'Ana: a millisecond later',
			'me: just before Mira',
			'me: just after Mira',
			'Mira: my first',
			'[Mira joined]',
			'Mira: my second',
			'[Niko joined]'
		]);
		expect(read(db, slot, mira, now)).toEqual(['me: my second', '[Niko joined]']);
		expect(read(db, slot, niko, now)).toEqual([]);
		// The owner reads all of it, in the order it was written, and sees where each person's
		// reading starts: the claimer's, here, after the message that tied with the claim.
		expect(read(db, slot, ana, now)).toEqual([
			'me: same millisecond as the claim',
			'[Bob joined]',
			'me: a millisecond later',
			'Bob: just before Mira',
			'Bob: just after Mira',
			'Mira: my first',
			'[Mira joined]',
			'Mira: my second',
			'[Niko joined]'
		]);
	});

	it('gives the owner everything, and never marks the owner as having joined, even when the clock was set back', () => {
		const db = createTestDb();
		const { ana, bob, mira, slot } = openedCall(db);
		say(db, slot, ana, 'one', NOW + 10 * SECOND);
		say(db, slot, bob, 'two', NOW + 11 * SECOND);
		done(joinSlot(db, slot.id, mira.id, NOW + 20 * SECOND));
		say(db, slot, mira, 'three', NOW + 21 * SECOND);
		// As if the slot had been posted by a clock that was ahead: its own time is later than
		// its claim and than everything written on it.
		db.update(slots)
			.set({ createdAt: NOW + 30 * SECOND })
			.where(eq(slots.id, slot.id))
			.run();
		expect(peopleOnCall(db, slot.id)[0]).toMatchObject({ role: 'owner', since: NOW + 30 * SECOND });

		expect(read(db, slot, ana, NOW + MINUTE)).toEqual([
			'me: one',
			'Bob: two',
			'[Mira joined]',
			'Mira: three'
		]);
		expect(read(db, slot, bob, NOW + MINUTE)).toEqual([
			'Ana: one',
			'me: two',
			'[Mira joined]',
			'Mira: three'
		]);
		expect(read(db, slot, mira, NOW + MINUTE)).toEqual(['me: three']);
	});

	it('puts the joined lines in the order people came on, whatever their seats', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, slot } = openedCall(db);
		done(joinSlot(db, slot.id, niko.id, NOW + 5 * SECOND));
		done(joinSlot(db, slot.id, mira.id, NOW + 5 * SECOND));
		// As a clock set back would leave it: the claimer's seat is later than the joiners', who
		// came on in the same millisecond as each other.
		db.update(slots)
			.set({ claimedAt: NOW + 9 * SECOND })
			.where(eq(slots.id, slot.id))
			.run();
		for (const seconds of [3, 7, 12]) {
			insertMessage(
				db,
				slot.id,
				ana.id,
				{ body: `at ${seconds}`, at: NOW + seconds * SECOND },
				NOW
			);
		}
		const joiners = peopleOnCall(db, slot.id).slice(2);
		expect(joiners.map((seat) => seat.since)).toEqual([NOW + 5 * SECOND, NOW + 5 * SECOND]);
		// Seat order is owner, claimer, joiners (those two by id): not the order of the lines.
		const tied = joiners.map((seat) => `[${seat.userId === mira.id ? 'Mira' : 'Niko'} joined]`);

		expect(read(db, slot, ana, NOW + MINUTE)).toEqual([
			'me: at 3',
			...tied,
			'me: at 7',
			'[Bob joined]',
			'me: at 12'
		]);
		expect(read(db, slot, mira, NOW + MINUTE)).toEqual(['Ana: at 7', '[Bob joined]', 'Ana: at 12']);
		expect(read(db, slot, bob, NOW + MINUTE)).toEqual(['Ana: at 12']);
	});

	it('starts over for someone who leaves and joins again', () => {
		const db = createTestDb();
		const { ana, bob, mira, slot } = openedCall(db);
		done(joinSlot(db, slot.id, mira.id, NOW + 10 * SECOND));
		say(db, slot, mira, 'I am in', NOW + 20 * SECOND);
		say(db, slot, bob, 'good', NOW + 21 * SECOND);

		done(leaveSlot(db, slot.id, mira.id, NOW + 30 * SECOND));
		// Gone at once, and what she wrote stays for those who had it.
		expect(listMessages(db, slot.id, mira.id, NOW + 30 * SECOND)).toBeNull();
		expect(postMessage(db, slot.id, mira.id, 'wait', NOW + 30 * SECOND)).toMatchObject({
			error: { code: 'not_on_call' }
		});
		expect(listMessages(db, slot.id, bob.id, NOW + 31 * SECOND)).toEqual({
			items: [
				expect.objectContaining({ authorName: 'Mira', body: 'I am in' }),
				expect.objectContaining({ authorName: 'Bob', body: 'good' })
			],
			readers: [{ name: 'Ana' }]
		});
		say(db, slot, ana, 'while Mira was away', NOW + 40 * SECOND);

		done(joinSlot(db, slot.id, mira.id, NOW + 50 * SECOND));
		say(db, slot, ana, 'welcome back', NOW + 55 * SECOND);

		// Not what was written while she was away, and not what she could read before.
		expect(read(db, slot, mira, NOW + MINUTE)).toEqual(['Ana: welcome back']);
		expect(read(db, slot, ana, NOW + MINUTE)).toEqual([
			'Mira: I am in',
			'Bob: good',
			'me: while Mira was away',
			'[Mira joined]',
			'me: welcome back'
		]);
	});

	it('lists the newest 50, oldest first, and marks only joins that fall among them', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, slot } = openedCall(db);
		expect(MESSAGES_LISTED).toBe(50);
		const at = (i: number) => NOW + MINUTE + i * SECOND;
		const write = (from: number, to: number, author: User) => {
			for (let i = from; i < to; i++) {
				insertMessage(db, slot.id, author.id, { body: `m${i}`, at: at(i) }, NOW);
			}
		};
		// Mira joins among the messages that will not be listed, Niko among those that will.
		write(0, 10, ana);
		done(joinSlot(db, slot.id, mira.id, at(10) - 1));
		write(10, 60, bob);
		done(joinSlot(db, slot.id, niko.id, at(60) - 1));
		write(60, 70, ana);
		const now = at(100);
		const bodies = (viewer: User) =>
			listMessages(db, slot.id, viewer.id, now)!.items.map((item) =>
				item.kind === 'message' ? item.body : `[${item.joinedName}]`
			);
		const range = (from: number, to: number) =>
			Array.from({ length: to - from }, (_, i) => `m${from + i}`);

		// Mira reads all of the 50 listed, so her joining is not marked; Niko's is.
		expect(bodies(ana)).toEqual([...range(20, 60), '[Niko]', ...range(60, 70)]);
		expect(bodies(bob)).toEqual(bodies(ana));
		// Mira may read 60 messages and gets the newest 50 of them; Niko may read 10, and gets all.
		expect(bodies(mira)).toEqual(bodies(ana));
		expect(bodies(niko)).toEqual(range(60, 70));
		// One more message pushes the oldest out, and nothing says that it was ever there.
		write(70, 71, bob);
		expect(bodies(ana)).toEqual([...range(21, 60), '[Niko]', ...range(60, 71)]);
		expect(Object.keys(listMessages(db, slot.id, ana.id, now)!)).toEqual(['items', 'readers']);
	});

	it('puts the line last for someone who came on after the last message, and has none in an empty chat', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, slot } = openedCall(db);
		done(joinSlot(db, slot.id, mira.id, NOW + 10 * SECOND));
		// Nothing has been written: nothing to mark, for anyone.
		for (const person of [ana, bob, mira]) expect(read(db, slot, person, NOW + MINUTE)).toEqual([]);
		expect(listMessages(db, slot.id, ana.id, NOW + MINUTE)?.readers).toEqual([
			{ name: 'Bob' },
			{ name: 'Mira' }
		]);

		say(db, slot, ana, 'who else is coming?', NOW + 20 * SECOND);
		done(joinSlot(db, slot.id, niko.id, NOW + 30 * SECOND));

		expect(read(db, slot, ana, NOW + MINUTE)).toEqual(['me: who else is coming?', '[Niko joined]']);
		expect(read(db, slot, mira, NOW + MINUTE)).toEqual([
			'Ana: who else is coming?',
			'[Niko joined]'
		]);
		expect(read(db, slot, niko, NOW + MINUTE)).toEqual([]);
	});

	it('names an author by the name they have now', () => {
		const db = createTestDb();
		const { ana, bob, slot } = openedCall(db);
		say(db, slot, bob, 'hello', NOW + 10 * SECOND);
		db.update(users).set({ displayName: 'Bobby' }).where(eq(users.id, bob.id)).run();

		expect(read(db, slot, ana, NOW + MINUTE)).toEqual(['Bobby: hello']);
		expect(listMessages(db, slot.id, ana.id, NOW + MINUTE)?.readers).toEqual([{ name: 'Bobby' }]);
	});
});

describe('when the call changes', () => {
	it('erases the chat when the claimer gives the slot back, and the next claimer starts a new one', () => {
		const db = createTestDb();
		const { ana, bob, mira, slot } = openedCall(db);
		say(db, slot, ana, 'for Bob only', NOW + 10 * SECOND);
		say(db, slot, bob, 'from Bob', NOW + 11 * SECOND);

		// Bob's clock is no part of it: he gives it back, and Mira claims, a moment EARLIER than
		// the messages were stamped. They are gone all the same.
		expect(done(releaseSlot(db, slot.id, bob.id, NOW + 5 * SECOND))).toEqual({ promotedId: null });
		expect(storedCount(db, slot.id)).toBe(0);
		expect(listMessages(db, slot.id, bob.id, NOW + 5 * SECOND)).toBeNull();
		expect(listMessages(db, slot.id, ana.id, NOW + 5 * SECOND)).toBeNull();
		done(claimSlot(db, slot.id, mira.id, NOW + 6 * SECOND));

		expect(listMessages(db, slot.id, mira.id, NOW + MINUTE)).toEqual({
			items: [],
			readers: [{ name: 'Ana' }]
		});
		expect(read(db, slot, ana, NOW + MINUTE)).toEqual([]);
		expect(listMessages(db, slot.id, bob.id, NOW + MINUTE)).toBeNull();
	});

	it('keeps the chat going when a joiner takes the claimer’s place', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, slot } = openedCall(db);
		say(db, slot, bob, 'before anyone joined', NOW + 10 * SECOND);
		done(joinSlot(db, slot.id, mira.id, NOW + 20 * SECOND));
		say(db, slot, bob, 'hello Mira', NOW + 30 * SECOND);
		done(joinSlot(db, slot.id, niko.id, NOW + 40 * SECOND));
		say(db, slot, mira, 'hello Niko', NOW + 50 * SECOND);

		expect(done(releaseSlot(db, slot.id, bob.id, NOW + MINUTE))).toEqual({ promotedId: mira.id });
		const now = NOW + 2 * MINUTE;

		// Bob is off the call: nothing, at once, what he wrote included.
		expect(listMessages(db, slot.id, bob.id, NOW + MINUTE)).toBeNull();
		expect(postMessage(db, slot.id, bob.id, 'sorry', NOW + MINUTE)).toMatchObject({
			error: { code: 'not_on_call' }
		});
		// Mira is the claimer now, and reads exactly what she read as a joiner: no more, no less.
		expect(peopleOnCall(db, slot.id)[1]).toMatchObject({ userId: mira.id, role: 'claimer' });
		expect(read(db, slot, mira, now)).toEqual([
			'Bob: hello Mira',
			'[Niko joined]',
			'me: hello Niko'
		]);
		expect(read(db, slot, niko, now)).toEqual(['Mira: hello Niko']);
		// What Bob wrote stays for those who already had it, under his name.
		expect(read(db, slot, ana, now)).toEqual([
			'Bob: before anyone joined',
			'[Mira joined]',
			'Bob: hello Mira',
			'[Niko joined]',
			'Mira: hello Niko'
		]);
		expect(listMessages(db, slot.id, ana.id, now)?.readers).toEqual([
			{ name: 'Mira' },
			{ name: 'Niko' }
		]);

		// Bob joins again: only from there on.
		done(joinSlot(db, slot.id, bob.id, now));
		say(db, slot, ana, 'welcome back', now + SECOND);
		expect(read(db, slot, bob, now + MINUTE)).toEqual(['Ana: welcome back']);
	});

	it('takes the chat from a claimer or a joiner the owner unfriends, at once', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko, slot } = openedCall(db);
		done(joinSlot(db, slot.id, mira.id, NOW + 10 * SECOND));
		done(joinSlot(db, slot.id, niko.id, NOW + 11 * SECOND));
		say(db, slot, niko, 'from Niko', NOW + 20 * SECOND);
		say(db, slot, bob, 'from Bob', NOW + 21 * SECOND);

		removeFriendship(db, ana.id, niko.id, NOW + 30 * SECOND);
		expect(listMessages(db, slot.id, niko.id, NOW + 30 * SECOND)).toBeNull();
		expect(postMessage(db, slot.id, niko.id, 'hm', NOW + 30 * SECOND)).toMatchObject({
			error: { code: 'not_on_call' }
		});
		expect(read(db, slot, mira, NOW + 31 * SECOND)).toEqual(['Niko: from Niko', 'Bob: from Bob']);

		// The claimer next: Mira takes his place and the chat goes on without him.
		removeFriendship(db, bob.id, ana.id, NOW + 40 * SECOND);
		expect(listMessages(db, slot.id, bob.id, NOW + 40 * SECOND)).toBeNull();
		expect(listMessages(db, slot.id, ana.id, NOW + MINUTE)).toEqual({
			items: [
				expect.objectContaining({ authorName: 'Niko', body: 'from Niko' }),
				expect.objectContaining({ authorName: 'Bob', body: 'from Bob' })
			],
			readers: [{ name: 'Mira' }]
		});
		// What the two who left wrote stays for Mira too, who had it already.
		expect(read(db, slot, mira, NOW + MINUTE)).toEqual(['Niko: from Niko', 'Bob: from Bob']);
	});

	it('leaves the chat alone when it is opened, closed, or two people on it who are not the owner fall out', () => {
		const db = createTestDb();
		const { ana, bob, mira, slot } = world(db);
		done(claimSlot(db, slot.id, bob.id, NOW + SECOND));
		say(db, slot, ana, 'one', NOW + 2 * SECOND);
		done(openToMutuals(db, slot.id, bob.id, NOW + 3 * SECOND));
		done(closeToMutuals(db, slot.id, ana.id, NOW + 4 * SECOND));
		done(openToMutuals(db, slot.id, ana.id, NOW + 5 * SECOND));
		done(joinSlot(db, slot.id, mira.id, NOW + 6 * SECOND));
		say(db, slot, mira, 'two', NOW + 7 * SECOND);

		removeFriendship(db, bob.id, mira.id, NOW + 8 * SECOND);

		expect(read(db, slot, ana, NOW + MINUTE)).toEqual(['me: one', '[Mira joined]', 'Mira: two']);
		expect(read(db, slot, bob, NOW + MINUTE)).toEqual(['Ana: one', '[Mira joined]', 'Mira: two']);
		expect(read(db, slot, mira, NOW + MINUTE)).toEqual(['me: two']);
	});

	it('erases the chat when the owner cancels, joiners or not', () => {
		const db = createTestDb();
		const { ana, bob, mira, slot } = openedCall(db);
		done(joinSlot(db, slot.id, mira.id, NOW + 10 * SECOND));
		say(db, slot, ana, 'one', NOW + 20 * SECOND);
		say(db, slot, mira, 'two', NOW + 21 * SECOND);

		done(cancelSlot(db, slot.id, ana.id, NOW + 30 * SECOND));

		expect(storedCount(db, slot.id)).toBe(0);
		// The people it was cancelled on still see the slot, as cancelled; none of them has a chat.
		expect(getSlotForViewer(db, slot.id, mira.id, NOW + 31 * SECOND)?.view).toBe('cancelled-on-me');
		for (const person of [ana, bob, mira]) {
			expect(listMessages(db, slot.id, person.id, NOW + 31 * SECOND)).toBeNull();
			expect(postMessage(db, slot.id, person.id, 'why?', NOW + 31 * SECOND)).toMatchObject({
				error: { code: 'not_on_call' }
			});
		}
		expect(storedCount(db, slot.id)).toBe(0);
	});
});

describe('a chat never outlives its call', () => {
	type Exit = (db: Db, people: ReturnType<typeof world>, now: number) => void;
	/** Every rule that takes a slot out of `claimed`. Each starts from Bob holding Ana's slot. */
	const exits: [string, Exit][] = [
		[
			'the claimer gives it back',
			(db, { bob, slot }, now) => void done(releaseSlot(db, slot.id, bob.id, now))
		],
		[
			'the owner cancels',
			(db, { ana, slot }, now) => void done(cancelSlot(db, slot.id, ana.id, now))
		],
		[
			'the owner cancels with joiners on it',
			(db, { ana, mira, niko, slot }, now) => {
				done(joinSlot(db, slot.id, mira.id, now));
				done(joinSlot(db, slot.id, niko.id, now + 1));
				insertMessage(db, slot.id, niko.id, { at: now + 2 }, now);
				done(cancelSlot(db, slot.id, ana.id, now + 3));
			}
		],
		[
			'the owner and the claimer stop being friends',
			(db, { ana, bob }, now) => void removeFriendship(db, ana.id, bob.id, now)
		],
		[
			'the claimer and the owner stop being friends, asked the other way round',
			(db, { ana, bob }, now) => void removeFriendship(db, bob.id, ana.id, now)
		],
		[
			'a joiner who took the claimer’s place gives it back in turn',
			(db, { bob, mira, slot }, now) => {
				done(joinSlot(db, slot.id, mira.id, now));
				insertMessage(db, slot.id, mira.id, { at: now + 1 }, now);
				expect(done(releaseSlot(db, slot.id, bob.id, now + 2))).toEqual({ promotedId: mira.id });
				expect(storedCount(db, slot.id)).toBeGreaterThan(0);
				done(releaseSlot(db, slot.id, mira.id, now + 3));
			}
		],
		[
			'a joiner who took the claimer’s place is unfriended by the owner',
			(db, { ana, bob, mira, slot }, now) => {
				done(joinSlot(db, slot.id, mira.id, now));
				removeFriendship(db, ana.id, bob.id, now + 1);
				expect(storedCount(db, slot.id)).toBeGreaterThan(0);
				removeFriendship(db, ana.id, mira.id, now + 2);
			}
		],
		[
			'every joiner leaves and then the claimer gives it back',
			(db, { bob, mira, slot }, now) => {
				done(joinSlot(db, slot.id, mira.id, now));
				insertMessage(db, slot.id, mira.id, { at: now + 1 }, now);
				done(leaveSlot(db, slot.id, mira.id, now + 2));
				done(releaseSlot(db, slot.id, bob.id, now + 3));
			}
		]
	];

	it.each(exits)('no message is left once %s', (_, exit) => {
		const db = createTestDb();
		const people = openedCall(db);
		const { ana, bob, slot } = people;
		// A second call of the same people, which must keep its chat throughout.
		const other = insertSlot(db, bob.id, { claimedBy: ana.id, startsAt: NOW + 3 * HOUR }, NOW);
		for (const where of [slot, other]) {
			say(db, where, ana, 'one', NOW + 10 * SECOND);
			say(db, where, bob, 'two', NOW + 11 * SECOND);
		}

		exit(db, people, NOW + MINUTE);

		const left = db.select().from(slots).where(eq(slots.id, slot.id)).get()!;
		expect(left.status).not.toBe('claimed');
		expect(storedCount(db, slot.id)).toBe(0);
		// Unfriending takes the two off each other's calls: the other slot is Bob's, claimed by Ana.
		const otherLeft = db.select().from(slots).where(eq(slots.id, other.id)).get()!;
		expect(storedCount(db, other.id)).toBe(otherLeft.status === 'claimed' ? 2 : 0);
	});

	it(
		'holds through a long random run of every rule: no chat without a call, no reader without a seat, nothing read from before a person came on',
		{ timeout: 60_000 },
		() => {
			const db = createTestDb();
			// A fixed seed: the same choices every time.
			let seed = 26;
			const random = () => {
				seed = (seed + 0x6d2b79f5) | 0;
				let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
				t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
				return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
			};
			const pick = <T>(from: T[]): T => from[Math.floor(random() * from.length)];

			const people = ['Ana', 'Bob', 'Mira', 'Niko', 'Teo'].map((displayName) =>
				insertUser(db, { displayName }, NOW)
			);
			const nameOf = new Map(people.map((person) => [person.id, person.displayName]));
			for (const [i, a] of people.entries()) {
				for (const b of people.slice(i + 1)) addFriendship(db, a.id, b.id, NOW);
			}
			let now = NOW;
			/** A slot that is on already; about one in three is over within a few minutes. */
			const post = (ownerId: string) =>
				insertSlot(
					db,
					ownerId,
					{ startsAt: now, endsAt: now + (random() < 0.3 ? 3 * MINUTE : 12 * HOUR) },
					now
				);
			// Three slots at a time. One that is cancelled or over is replaced, and still watched.
			const live = [post(people[0].id), post(people[1].id), post(people[2].id)];
			const retired: Slot[] = [];
			const replace = (slot: Slot) => {
				retired.push(slot);
				live[live.indexOf(slot)] = post(slot.ownerId);
			};
			/** For each message: who was on the call when it was written. */
			const audience = new Map<string, Set<string>>();
			const row = (slotId: string) => db.select().from(slots).where(eq(slots.id, slotId)).get();
			const stored = () => db.get<{ n: number }>(sql`select count(*) as n from slot_messages`).n;
			const counts = { posted: 0, read: 0, erased: 0, checked: 0, step: 0 };
			/**
			 * How many rows this database has had written, changed or deleted so far (SQLite keeps
			 * count). Most tries are refused and change nothing: a step that leaves this as it
			 * was has nothing new to check.
			 */
			const written = () => db.get<{ n: number }>(sql`select total_changes() as n`).n;

			/** Each rule with how often it is tried, by a person and on a slot picked at random. */
			type Rule = (slot: Slot, who: User, other: User) => void;
			/** A rule that can take people off, or erase the chat of, slots it was not tried on. */
			const ANY_SLOT = true;
			const weighted: [times: number, rule: Rule, anySlot?: boolean][] = [
				[10, (slot, who) => void claimSlot(db, slot.id, who.id, now)],
				[5, (slot, who) => void openToMutuals(db, slot.id, who.id, now)],
				[1, (slot, who) => void closeToMutuals(db, slot.id, who.id, now)],
				[8, (slot, who) => void joinSlot(db, slot.id, who.id, now)],
				[2, (slot, who) => void leaveSlot(db, slot.id, who.id, now)],
				[1, (slot, who) => void releaseSlot(db, slot.id, who.id, now)],
				[1, (slot, who) => void (cancelSlot(db, slot.id, who.id, now).ok && replace(slot))],
				[1, (_, who, other) => void removeFriendship(db, who.id, other.id, now), ANY_SLOT],
				[5, (_, who, other) => void addFriendship(db, who.id, other.id, now)],
				// The three that end a call, by the people they work for, so that calls end often:
				// the claimer gives back, the owner cancels, the owner drops someone on the call.
				[1, (slot) => void releaseSlot(db, slot.id, row(slot.id)?.claimedBy ?? '', now)],
				[1, (slot) => void (cancelSlot(db, slot.id, slot.ownerId, now).ok && replace(slot))],
				[
					1,
					(slot) => {
						const seated = peopleOnCall(db, slot.id).slice(1);
						if (seated.length > 0) removeFriendship(db, slot.ownerId, pick(seated).userId, now);
					},
					ANY_SLOT
				],
				[
					1,
					() => {
						cleanUp(db, now);
						// After the cleanup, no slot that is over has a message left.
						for (const slot of [...live, ...retired]) {
							if (slot.endsAt <= now) expect(storedCount(db, slot.id)).toBe(0);
						}
					},
					ANY_SLOT
				]
			];
			const rules = weighted.flatMap(([times, rule, anySlot = false]) =>
				Array.from({ length: times }, () => ({ rule, anySlot }))
			);
			const ON_A_CALL = ['mine-claimed', 'claimed-by-me', 'joined'];
			const write = (slot: Slot, who: User) => {
				const onCall = peopleOnCall(db, slot.id).map((seat) => seat.userId);
				const before = storedCount(db, slot.id);
				const posted = postMessage(db, slot.id, who.id, `step ${counts.step}`, now);
				if (posted.ok) {
					// Only someone seated on a call that is still on can write.
					expect(onCall).toContain(who.id);
					expect(slot.endsAt).toBeGreaterThan(now);
					audience.set(posted.value.id, new Set(onCall));
					counts.posted += 1;
				} else {
					expect(storedCount(db, slot.id)).toBe(before);
					// Someone without a seat is told that, and nothing else.
					if (!onCall.includes(who.id)) expect(posted.error.code).toBe('not_on_call');
				}
			};
			const check = (slot: Slot) => {
				counts.checked += 1;
				const state = row(slot.id);
				// Cleanup deletes slots that ended unclaimed or cancelled, and their chats with them.
				if (!state) return expect(storedCount(db, slot.id)).toBe(0);
				// 1. A slot that is not `claimed` has no messages.
				if (state.status !== 'claimed') {
					expect(storedCount(db, slot.id), `step ${counts.step}: ${state.status}`).toBe(0);
				}
				const seats = peopleOnCall(db, slot.id);
				for (const person of people) {
					const chat = listMessages(db, slot.id, person.id, now);
					// The chat is there exactly when the slot's page shows this person a call. The
					// chat module makes views.ts's friendship tests itself; this is what holds the
					// two together.
					const view = getSlotForViewer(db, slot.id, person.id, now)?.view ?? 'none';
					expect(chat !== null, `step ${counts.step}: ${person.displayName} sees ${view}`).toBe(
						ON_A_CALL.includes(view)
					);
					if (!chat) continue;
					counts.read += 1;
					// 2. Nobody who has a chat lacks a seat, or has it after the end.
					const seat = seats.find((candidate) => candidate.userId === person.id);
					if (!seat) throw new Error(`step ${counts.step}: ${person.displayName} has no seat`);
					expect(state.endsAt).toBeGreaterThan(now);
					// 3. Nobody reads a message written while they were not on the call.
					for (const item of chat.items) {
						if (item.kind !== 'message') continue;
						expect(
							audience.get(item.id)?.has(person.id),
							`step ${counts.step}: ${person.displayName} reads "${item.body}"`
						).toBe(true);
						if (seat.role !== 'owner') expect(item.at).toBeGreaterThan(seat.since);
					}
					// The readers named are the other people seated, and nobody else.
					expect(chat.readers.map((reader) => reader.name)).toEqual(
						seats.filter((other) => other !== seat).map((other) => nameOf.get(other.userId))
					);
				}
			};

			for (counts.step = 0; counts.step < 400; counts.step++) {
				now += 1 + Math.floor(random() * 8 * SECOND);
				for (const slot of [...live]) {
					if (slot.endsAt > now) continue;
					replace(slot);
					check(slot);
				}
				const index = Math.floor(random() * live.length);
				const slot = live[index];
				const who = pick(people);
				const other = pick(people.filter((person) => person !== who));
				const before = stored();
				const was = written();
				// Writing is about every third step, mostly by someone on the call, so that there
				// are chats to lose.
				const seated = peopleOnCall(db, slot.id).map((seat) => seat.userId);
				const chosen = seated.length > 0 && random() < 0.7 ? pick(seated) : who.id;
				const writer = people.find((person) => person.id === chosen) ?? who;
				let anySlot = false;
				if (random() < 0.35) {
					write(slot, writer);
				} else {
					const tried = pick(rules);
					tried.rule(slot, who, other);
					anySlot = tried.anySlot;
				}
				if (stored() < before) counts.erased += 1;

				// Every live slot after a rule that can reach any of them, and every 25th step
				// whatever happened; otherwise the slot the step was tried on (and its replacement,
				// if that cancelled it), unless the try changed nothing at all. A slot that is
				// cancelled or over cannot change any more: it is looked at when that happens and
				// once more at the end.
				if (counts.step % 25 === 0) live.forEach(check);
				else if (written() === was) continue;
				else if (anySlot) live.forEach(check);
				else new Set([slot, live[index]]).forEach(check);
			}
			[...live, ...retired].forEach(check);

			// The run did what it is here for: chats were written, read and lost many times over.
			expect(counts).toMatchObject({ step: 400 });
			expect(counts.posted).toBeGreaterThan(30);
			expect(counts.read).toBeGreaterThan(150);
			expect(counts.checked).toBeGreaterThan(150);
			expect(counts.erased).toBeGreaterThan(8);
			expect(retired.length).toBeGreaterThan(3);
		}
	);
});
