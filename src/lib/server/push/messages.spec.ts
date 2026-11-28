import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { users } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import {
	acceptedMessage,
	cancelledMessage,
	cantMakeItMessage,
	CHAT_PUSH_MAX_LENGTH,
	chatMessage,
	claimedMessage,
	joinableMessage,
	joinedMessage,
	openedMessage,
	postedMessage,
	promotedMessage,
	releasedMessage,
	requestMessage,
	whenText,
	whoCalls,
	type OnCall
} from '#lib/server/push/messages.ts';
import type { PushPayload } from '#lib/push/payload.ts';
import { getSlotForViewer } from '#lib/server/slots/index.ts';
import { describeWhen, headingFor } from '../../../routes/slots/[id]/slot-page.ts';

const HOUR_MS = 60 * 60 * 1000;
/** Friday 27 November 2026, 12:00 UTC: noon in London, 21:00 in Tokyo, 01:00 on Saturday in Auckland. */
const NOW = Date.UTC(2026, 10, 27, 12, 0);

const slot = {
	id: 'slot1',
	ownerName: 'Ana',
	startsAt: Date.UTC(2026, 10, 27, 16, 0),
	endsAt: Date.UTC(2026, 10, 27, 17, 0),
	note: null
};

const contact = { phone: null, reachNote: null };
type Others = OnCall['others'];
const MIRA: Others = [{ name: 'Mira', contact: null }];

/** The slot as its owner, its claimer and a friend who joined see it, with `others` joined too. */
const asOwner = (others: Others = []): OnCall => ({
	...slot,
	view: 'mine-claimed',
	claimerName: 'Bob',
	contact,
	opened: true,
	others
});
const asClaimer = (others: Others = []): OnCall => ({
	...slot,
	view: 'claimed-by-me',
	contact,
	opened: true,
	others
});
const asJoiner = (others: Others = []): OnCall => ({
	...slot,
	view: 'joined',
	claimerName: 'Bob',
	contact,
	claimerContact: null,
	others
});

describe('whenText', () => {
	it('is the bare range for a slot that starts today', () => {
		expect(whenText(slot.startsAt, slot.endsAt, 'Europe/London', NOW)).toBe('16:00–17:00');
		expect(whenText(slot.startsAt, slot.endsAt, 'Europe/Sofia', NOW)).toBe('18:00–19:00');
	});

	it("names the day when it is not today, by the reader's own calendar", () => {
		// 16:00 UTC on Friday is 01:00 on Saturday in Tokyo, where it is still Friday evening.
		expect(whenText(slot.startsAt, slot.endsAt, 'Asia/Tokyo', NOW)).toBe('tomorrow 01:00–02:00');
		const sunday = Date.UTC(2026, 10, 29, 16, 0);
		expect(whenText(sunday, sunday + HOUR_MS, 'Europe/London', NOW)).toBe('Sunday 16:00–17:00');
		// The furthest a slot can be: a week ahead, where a bare weekday would read as today.
		const nextFriday = Date.UTC(2026, 11, 4, 12, 0);
		expect(whenText(nextFriday, nextFriday + HOUR_MS, 'Europe/London', NOW)).toBe(
			'Fri 4 Dec 12:00–13:00'
		);
	});

	it('says UTC when the reader has no zone, instead of passing UTC off as their own time', () => {
		expect(whenText(slot.startsAt, slot.endsAt, null, NOW)).toBe('16:00–17:00 UTC');
		const sunday = Date.UTC(2026, 10, 29, 16, 0);
		expect(whenText(sunday, sunday + HOUR_MS, null, NOW)).toBe('Sunday 16:00–17:00 UTC');
		expect(postedMessage(slot, null, NOW).title).toBe('Ana is free 16:00–17:00 UTC');
		expect(releasedMessage({ ...slot, releaserName: 'Bob' }, null, NOW).body).toBe(
			'Your slot 16:00–17:00 UTC is open again.'
		);
		// Someone whose zone really is UTC is told the time like anyone else.
		expect(whenText(slot.startsAt, slot.endsAt, 'UTC', NOW)).toBe('16:00–17:00');
	});

	it('is today for a slot under way, also one that began before midnight', () => {
		const began = Date.UTC(2026, 10, 27, 10, 30);
		const ends = Date.UTC(2026, 10, 27, 12, 30);
		expect(whenText(began, ends, 'Europe/London', NOW)).toBe('10:30–12:30');
		// In Auckland that is 23:30 on Friday to 01:30 on Saturday, read at 01:00 on Saturday.
		expect(whenText(began, ends, 'Pacific/Auckland', NOW)).toBe('23:30–01:30');
	});
});

describe('the notifications', () => {
	it('posted: who is free and when; the body is the note, or what a tap does', () => {
		expect(postedMessage(slot, 'Europe/London', NOW)).toEqual({
			title: 'Ana is free 16:00–17:00',
			body: 'Tap to claim it.',
			tag: 'slot-slot1',
			url: '/slots/slot1'
		});
		expect(postedMessage({ ...slot, note: 'Walking the dog' }, 'Asia/Tokyo', NOW)).toEqual({
			title: 'Ana is free tomorrow 01:00–02:00',
			body: 'Walking the dog',
			tag: 'slot-slot1',
			url: '/slots/slot1'
		});
		const sunday = Date.UTC(2026, 10, 29, 18, 0);
		expect(
			postedMessage({ ...slot, startsAt: sunday, endsAt: sunday + HOUR_MS }, 'Europe/London', NOW)
				.title
		).toBe('Ana is free Sunday 18:00–19:00');
	});

	it('claimed: who will call the owner, and when', () => {
		expect(claimedMessage({ ...slot, claimerName: 'Bob' }, 'Europe/Sofia', NOW)).toEqual({
			title: 'Bob will call you 18:00–19:00',
			body: 'Tap to open it.',
			tag: 'slot-slot1',
			url: '/slots/slot1'
		});
	});

	it('released: who cannot make it, and that the slot is open again', () => {
		expect(releasedMessage({ ...slot, releaserName: 'Bob' }, 'Europe/Sofia', NOW)).toEqual({
			title: "Bob can't make it",
			body: 'Your slot 18:00–19:00 is open again.',
			tag: 'slot-slot1',
			url: '/slots/slot1'
		});
		expect(releasedMessage({ ...slot, releaserName: 'Bob' }, 'Asia/Tokyo', NOW).body).toBe(
			'Your slot tomorrow 01:00–02:00 is open again.'
		);
	});

	it('cancelled: who had to cancel, and when it would have been', () => {
		expect(cancelledMessage(slot, 'Europe/London', NOW)).toEqual({
			title: 'Ana had to cancel 16:00–17:00',
			body: 'That call is off.',
			tag: 'slot-slot1',
			url: '/slots/slot1'
		});
	});

	it('opened: to the other of the two, who opened it; to a friend of both, that they may join', () => {
		expect(openedMessage(slot, 'Bob', 'Europe/Sofia', NOW)).toEqual({
			title: 'Bob opened your catch-up 18:00–19:00',
			body: 'Mutual friends can join.',
			tag: 'slot-slot1',
			url: '/slots/slot1'
		});
		expect(openedMessage(slot, 'Ana', 'Asia/Tokyo', NOW).title).toBe(
			'Ana opened your catch-up tomorrow 01:00–02:00'
		);
		expect(joinableMessage({ ...slot, claimerName: 'Bob' }, 'Europe/London', NOW)).toEqual({
			title: 'Ana and Bob are catching up 16:00–17:00',
			body: 'Tap to join them.',
			tag: 'slot-slot1',
			url: '/slots/slot1'
		});
		expect(joinableMessage({ ...slot, claimerName: 'Bob' }, null, NOW).title).toBe(
			'Ana and Bob are catching up 16:00–17:00 UTC'
		);
	});

	it('joined: who is joining and when, and who starts the call now', () => {
		expect(joinedMessage(asOwner(MIRA), 'Mira', 'Europe/Sofia', NOW)).toEqual({
			title: 'Mira is joining 18:00–19:00',
			body: 'You start the call.',
			tag: 'slot-slot1',
			url: '/slots/slot1'
		});
		expect(joinedMessage(asClaimer(MIRA), 'Mira', 'Asia/Tokyo', NOW)).toMatchObject({
			title: 'Mira is joining tomorrow 01:00–02:00',
			body: 'Ana will call you.'
		});
		expect(joinedMessage(asJoiner(MIRA), 'Mira', null, NOW)).toMatchObject({
			title: 'Mira is joining 16:00–17:00 UTC',
			body: 'Ana will call you.'
		});
	});

	it("can't make it: who went, and who starts the call now, with the time", () => {
		expect(cantMakeItMessage(asOwner(MIRA), 'Teo', 'Europe/Sofia', NOW)).toEqual({
			title: "Teo can't make it",
			body: 'You start the call 18:00–19:00.',
			tag: 'slot-slot1',
			url: '/slots/slot1'
		});
		expect(cantMakeItMessage(asOwner(), 'Teo', 'Europe/Sofia', NOW).body).toBe(
			'Bob will call you 18:00–19:00.'
		);
		expect(cantMakeItMessage(asClaimer(MIRA), 'Teo', 'Asia/Tokyo', NOW).body).toBe(
			'Ana will call you tomorrow 01:00–02:00.'
		);
		expect(cantMakeItMessage(asClaimer(), 'Teo', null, NOW).body).toBe(
			"You're calling Ana 16:00–17:00 UTC."
		);
		expect(cantMakeItMessage(asJoiner(), 'Teo', 'Europe/London', NOW).body).toBe(
			'Ana will call you 16:00–17:00.'
		);
	});

	it('promoted: the call is theirs to make now, and who cannot make it', () => {
		expect(promotedMessage(slot, 'Bob', 'Asia/Tokyo', NOW)).toEqual({
			title: "You're calling Ana now",
			body: "Bob can't make it tomorrow 01:00–02:00.",
			tag: 'slot-slot1',
			url: '/slots/slot1'
		});
	});

	// Who starts the call is decided on the slot's page (`headingFor`). A notification that said
	// otherwise would send the wrong person to the phone.
	it('says who starts the call exactly as the reader’s own page does', () => {
		const when = describeWhen(slot.startsAt, slot.endsAt, 'UTC', NOW);
		const views = [
			asOwner(),
			asOwner(MIRA),
			asClaimer(),
			asClaimer(MIRA),
			asJoiner(),
			asJoiner(MIRA)
		];
		const said = views.map((view) => {
			const line = whoCalls(view);
			const heading = headingFor(view, when, null);
			if (line === 'You start the call') {
				expect(heading, line).toMatch(/^You start the call /);
			} else if (line.endsWith(' will call you')) {
				// The same person, in the same words.
				expect(heading, line).toContain(`${line} between`);
			} else {
				expect(line).toBe("You're calling Ana");
				expect(heading, line).toMatch(/call Ana between/);
				expect(heading, line).not.toContain('will call you');
			}
			return line;
		});
		expect(said).toEqual([
			'Bob will call you',
			'You start the call',
			"You're calling Ana",
			'Ana will call you',
			'Ana will call you',
			'Ana will call you'
		]);
	});

	it('every notification about one slot has the same tag, so the newest replaces the rest', () => {
		const tags = [
			postedMessage(slot, 'UTC', NOW),
			claimedMessage({ ...slot, claimerName: 'Bob' }, 'UTC', NOW),
			releasedMessage({ ...slot, releaserName: 'Bob' }, 'UTC', NOW),
			cancelledMessage(slot, 'UTC', NOW),
			openedMessage(slot, 'Bob', 'UTC', NOW),
			joinableMessage({ ...slot, claimerName: 'Bob' }, 'UTC', NOW),
			joinedMessage(asOwner(MIRA), 'Mira', 'UTC', NOW),
			cantMakeItMessage(asOwner(), 'Mira', 'UTC', NOW),
			promotedMessage(slot, 'Bob', 'UTC', NOW)
		].map((message) => message.tag);
		expect(new Set(tags)).toEqual(new Set(['slot-slot1']));
		expect(postedMessage({ ...slot, id: 'slot2' }, 'UTC', NOW).tag).toBe('slot-slot2');
	});
});

describe('a name stored before names were cleaned (#42)', () => {
	/** A line break, a direction override and a zero-width space: a forged second line. */
	const FORGED = 'Bob\u202E\u2028Ana had to cancel\u200B';
	/** What is left of it on a locked screen. */
	const ONE_LINE = 'Bob Ana had to cancel';
	/** Nothing in it is drawn: a joiner, an override, a Hangul filler. */
	const INVISIBLE = '\u200D\u202E\u3164';
	const UNSAFE = /[\p{Cc}\u2028\u2029\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

	/** The call as its owner sees it, with `claimerName` as the claimer's name. */
	const ownerWith = (claimerName: string): OnCall => ({
		...slot,
		view: 'mine-claimed',
		claimerName,
		contact,
		opened: true,
		others: []
	});

	/** Every notification that carries a name, with `name` in each of its places. */
	function everyNotification(name: string): PushPayload[] {
		return [
			postedMessage({ ...slot, ownerName: name }, 'UTC', NOW),
			claimedMessage({ ...slot, claimerName: name }, 'UTC', NOW),
			releasedMessage({ ...slot, releaserName: name }, 'UTC', NOW),
			cancelledMessage({ ...slot, ownerName: name }, 'UTC', NOW),
			openedMessage(slot, name, 'UTC', NOW),
			joinableMessage({ ...slot, ownerName: name, claimerName: name }, 'UTC', NOW),
			joinedMessage(ownerWith(name), name, 'UTC', NOW),
			joinedMessage({ ...asClaimer(), ownerName: name }, 'Mira', 'UTC', NOW),
			cantMakeItMessage({ ...asJoiner(), ownerName: name }, name, 'UTC', NOW),
			promotedMessage({ ...slot, ownerName: name }, name, 'UTC', NOW)
		];
	}

	it('is put on one line, with nothing that reverses or breaks the words around it', () => {
		for (const { title, body } of everyNotification(FORGED)) {
			expect(`${title} | ${body}`).toContain(ONE_LINE);
			expect(title).not.toMatch(UNSAFE);
			expect(body).not.toMatch(UNSAFE);
		}
		expect(promotedMessage(slot, FORGED, 'UTC', NOW).body).toBe(
			`${ONE_LINE} can't make it 16:00–17:00.`
		);
		expect(whoCalls(ownerWith(FORGED))).toBe(`${ONE_LINE} will call you`);
	});

	it('is "Someone" in a sentence when nothing of it is visible', () => {
		const said = everyNotification(INVISIBLE).map(({ title, body }) => `${title} | ${body}`);
		expect(said).toEqual([
			'Someone is free 16:00–17:00 | Tap to claim it.',
			'Someone will call you 16:00–17:00 | Tap to open it.',
			"Someone can't make it | Your slot 16:00–17:00 is open again.",
			'Someone had to cancel 16:00–17:00 | That call is off.',
			'Someone opened your catch-up 16:00–17:00 | Mutual friends can join.',
			'Someone and Someone are catching up 16:00–17:00 | Tap to join them.',
			'Someone is joining 16:00–17:00 | Someone will call you.',
			"Mira is joining 16:00–17:00 | You're calling Someone.",
			"Someone can't make it | Someone will call you 16:00–17:00.",
			"You're calling Someone now | Someone can't make it 16:00–17:00."
		]);
		// The chat's title has no sentence to keep whole: it is the time alone.
		expect(chatMessage(slot, '\u200D\u{E0067}', 'ok', 'UTC', NOW).title).toBe('16:00–17:00');
	});

	it('is cleaned when read from the database into a notification', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		addFriendship(db, ana.id, bob.id, NOW);
		// Written past `checkName`, as a name saved before #42 could be.
		db.update(users)
			.set({ displayName: `Ana\u202E\u2028Teo is free 09:00` })
			.where(eq(users.id, ana.id))
			.run();
		const posted = insertSlot(db, ana.id, { startsAt: slot.startsAt, endsAt: slot.endsAt }, NOW);
		const seen = getSlotForViewer(db, posted.id, bob.id, NOW);
		expect(seen?.view).toBe('open');
		expect(postedMessage(seen!, 'Europe/Sofia', NOW).title).toBe(
			'Ana Teo is free 09:00 is free 18:00–19:00'
		);
	});
});

describe('the notification of a chat message', () => {
	const note = { ...slot, note: 'Walking the dog' };

	it('is who wrote it and when the call is, with the message as its body', () => {
		expect(chatMessage(note, 'Bob', 'Calling in 5', 'Europe/Sofia', NOW)).toEqual({
			title: 'Bob · 18:00–19:00',
			body: 'Calling in 5',
			tag: 'chat-slot1',
			url: '/slots/slot1'
		});
	});

	it("gives the time in the reader's zone, with the day when it is not today, or as UTC", () => {
		expect(chatMessage(slot, 'Bob', 'ok', 'Asia/Tokyo', NOW).title).toBe(
			'Bob · tomorrow 01:00–02:00'
		);
		expect(chatMessage(slot, 'Bob', 'ok', null, NOW).title).toBe('Bob · 16:00–17:00 UTC');
	});

	it('has a tag of its own: it never takes the place of news about the call', () => {
		const about = claimedMessage({ ...slot, claimerName: 'Bob' }, 'UTC', NOW);
		const said = chatMessage(slot, 'Bob', 'ok', 'UTC', NOW);
		expect(said.tag).not.toBe(about.tag);
		// One per chat: a later message replaces an earlier one of the same call, and no other's.
		expect(chatMessage(slot, 'Mira', 'me too', 'UTC', NOW).tag).toBe(said.tag);
		expect(chatMessage({ ...slot, id: 'slot2' }, 'Bob', 'ok', 'UTC', NOW).tag).toBe('chat-slot2');
	});

	it('says nothing of the note', () => {
		expect(JSON.stringify(chatMessage(note, 'Bob', 'ok', 'UTC', NOW))).not.toContain('dog');
	});

	it('keeps a message of 120 characters whole and cuts a longer one to 119 and "…"', () => {
		expect(CHAT_PUSH_MAX_LENGTH).toBe(120);
		const fits = 'a'.repeat(120);
		expect(chatMessage(slot, 'Bob', fits, 'UTC', NOW).body).toBe(fits);
		expect(chatMessage(slot, 'Bob', `${fits}b`, 'UTC', NOW).body).toBe(`${'a'.repeat(119)}…`);
	});

	it('has only the time for a title when the name has nothing visible in it', () => {
		expect(chatMessage(slot, '\u202e\u200b\u3164', 'ok', 'Europe/Sofia', NOW).title).toBe(
			'18:00–19:00'
		);
	});

	it('cuts between characters as they are seen: an emoji made of several stays whole', () => {
		const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
		const thumb = '\u{1F44D}\u{1F3FD}';
		for (const one of [family, thumb, '\u{1F1E7}\u{1F1EC}', 'e\u0301']) {
			expect(chatMessage(slot, 'Bob', one.repeat(120), 'UTC', NOW).body).toBe(one.repeat(120));
			expect(chatMessage(slot, 'Bob', one.repeat(121), 'UTC', NOW).body).toBe(
				`${one.repeat(119)}…`
			);
		}
	});

	it('counts characters, not halves of them: an emoji is never cut in two', () => {
		const fits = '😀'.repeat(120);
		expect(chatMessage(slot, 'Bob', fits, 'UTC', NOW).body).toBe(fits);
		const cut = chatMessage(slot, 'Bob', '😀'.repeat(200), 'UTC', NOW).body;
		expect(cut).toBe(`${'😀'.repeat(119)}…`);
		expect(cut.isWellFormed()).toBe(true);
	});

	it('is one line on a locked screen, whatever was typed as the message or as the name', () => {
		const forged = chatMessage(
			slot,
			'Bob\u202e\nAna had to cancel',
			'ok\n\nAna · 16:00–17:00\nThat call is off.\u202e\u200b',
			'UTC',
			NOW
		);
		expect(forged.title).toBe('Bob Ana had to cancel · 16:00–17:00');
		expect(forged.body).toBe('ok Ana · 16:00–17:00 That call is off.');
		// Cleaned first, then cut: what is dropped does not count toward the 120.
		const padded = `${'a \n'.repeat(60)}b`;
		expect(chatMessage(slot, 'Bob', padded, 'UTC', NOW).body).toBe(`${'a '.repeat(59)}a…`);
	});
});

describe('the notifications of a friend request', () => {
	it('say who, with one tag per person and the Friends page to open', () => {
		expect(requestMessage('Ana', 'user-ana')).toEqual({
			title: 'Ana wants to connect',
			body: '',
			tag: 'request-user-ana',
			url: '/friends'
		});
		expect(acceptedMessage('Teo', 'user-teo')).toEqual({
			title: 'Teo accepted',
			body: '',
			tag: 'request-user-teo',
			url: '/friends'
		});
	});

	it('put a name on one line, or say "Someone" when nothing of it is visible (#42)', () => {
		const forged = 'Bob\u202E\u2028Ana had to cancel\u200B';
		expect(requestMessage(forged, 'x').title).toBe('Bob Ana had to cancel wants to connect');
		expect(acceptedMessage(forged, 'x').title).toBe('Bob Ana had to cancel accepted');
		expect(requestMessage('\u200D\u202E\u3164', 'x').title).toBe('Someone wants to connect');
		expect(acceptedMessage('\u200D\u202E\u3164', 'x').title).toBe('Someone accepted');
	});
});
