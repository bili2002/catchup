import { describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { claimSlot } from '#lib/server/slots/index.ts';
import {
	dayPhrase,
	describeWhen,
	headingFor,
	LOST_RACE_MESSAGE,
	noticeFor,
	whatsAppNumber,
	type When
} from './slot-page.ts';

const HOUR_MS = 60 * 60 * 1000;
/** Thursday 26 November 2026, 12:00 UTC: 14:00 in Sofia, 07:00 in New York. */
const NOON = Date.UTC(2026, 10, 26, 12, 0);

describe('describeWhen', () => {
	it('gives the times and the range in the viewer’s zone', () => {
		const startsAt = NOON + 6 * HOUR_MS;
		const endsAt = startsAt + HOUR_MS;

		expect(describeWhen(startsAt, endsAt, 'UTC', NOON)).toEqual({
			from: '18:00',
			to: '19:00',
			range: '18:00–19:00',
			day: 'today'
		});
		expect(describeWhen(startsAt, endsAt, 'Europe/Sofia', NOON)).toMatchObject({
			from: '20:00',
			to: '21:00',
			range: '20:00–21:00',
			day: 'today'
		});
	});

	it('names the day in the viewer’s zone, not the server’s', () => {
		// 23:00 UTC on Thursday is already Friday 01:00 in Sofia.
		const startsAt = NOON + 11 * HOUR_MS;

		expect(describeWhen(startsAt, startsAt + HOUR_MS, 'UTC', NOON).day).toBe('today');
		expect(describeWhen(startsAt, startsAt + HOUR_MS, 'Europe/Sofia', NOON).day).toBe('tomorrow');
		expect(describeWhen(startsAt, startsAt + HOUR_MS, 'America/New_York', NOON).day).toBe('today');
	});

	it('calls a slot that is under way "today", also when it began before midnight', () => {
		const startsAt = Date.UTC(2026, 10, 26, 23, 30);
		const afterMidnight = Date.UTC(2026, 10, 27, 0, 10);

		expect(describeWhen(startsAt, startsAt + HOUR_MS, 'UTC', afterMidnight)).toEqual({
			from: '23:30',
			to: '00:30',
			range: '23:30–00:30',
			day: 'today'
		});
	});
});

describe('dayPhrase', () => {
	it('reads on after a time: today, tomorrow, on a weekday, on a date', () => {
		const day = 24 * HOUR_MS;

		expect(dayPhrase(NOON, 'UTC', NOON)).toBe('today');
		expect(dayPhrase(NOON + day, 'UTC', NOON)).toBe('tomorrow');
		expect(dayPhrase(NOON + 2 * day, 'UTC', NOON)).toBe('on Saturday');
		expect(dayPhrase(NOON + 6 * day, 'UTC', NOON)).toBe('on Wednesday');
		// A week ahead a bare weekday would be read as today.
		expect(dayPhrase(NOON + 7 * day, 'UTC', NOON)).toBe('on Thu 3 Dec');
	});
});

describe('whatsAppNumber', () => {
	it('is the stored number without its plus', () => {
		expect(whatsAppNumber('+15550100')).toBe('15550100');
	});
});

describe('noticeFor', () => {
	const query = (text: string) => new URLSearchParams(text);

	it('acknowledges an action only while the slot is in the state that action leaves', () => {
		expect(noticeFor(query('lost=1'), 'taken')).toBe('lost');
		expect(noticeFor(query('released=1'), 'open')).toBe('released');
		expect(noticeFor(query('cancelled=1'), null)).toBe('cancelled');
	});

	it('says nothing without a flag', () => {
		expect(noticeFor(query(''), 'taken')).toBeNull();
		expect(noticeFor(query(''), 'open')).toBeNull();
		expect(noticeFor(query(''), null)).toBeNull();
		expect(noticeFor(query('posted=1'), 'mine-open')).toBeNull();
	});

	it('ignores a flag the slot’s state does not bear out', () => {
		// The holder gave it back after the race: the page offers the slot again, with no regrets.
		expect(noticeFor(query('lost=1'), 'open')).toBeNull();
		expect(noticeFor(query('lost=1'), null)).toBeNull();
		// Claimed again after giving it back.
		expect(noticeFor(query('released=1'), 'claimed-by-me')).toBeNull();
		expect(noticeFor(query('released=1'), 'taken')).toBeNull();
		// A flag typed onto a slot that is still there says nothing about it.
		expect(noticeFor(query('cancelled=1'), 'open')).toBeNull();
		expect(noticeFor(query('cancelled=1'), 'mine-open')).toBeNull();
	});
});

describe('headingFor', () => {
	const when: When = { from: '18:00', to: '19:00', range: '18:00–19:00', day: 'today' };
	const core = { id: 'slot', ownerName: 'Ana', startsAt: 0, endsAt: 1, note: null };
	const contact = { phone: null, reachNote: null };

	it('says what the slot is to each viewer', () => {
		expect(headingFor({ ...core, view: 'open' }, when, null)).toBe('Ana is free 18:00–19:00 today');
		expect(headingFor({ ...core, view: 'claimed-by-me', contact }, when, null)).toBe(
			"It's yours — call Ana between 18:00 and 19:00 today"
		);
		expect(headingFor({ ...core, view: 'mine-open' }, when, null)).toBe(
			"You're free 18:00–19:00 today"
		);
		expect(headingFor({ ...core, view: 'mine-released', releaserName: 'Bob' }, when, null)).toBe(
			"You're free 18:00–19:00 today"
		);
		expect(
			headingFor({ ...core, view: 'mine-claimed', claimerName: 'Bob', contact }, when, null)
		).toBe('Bob will call you between 18:00 and 19:00 today');
		expect(headingFor({ ...core, view: 'taken' }, when, null)).toBe('Taken');
		expect(headingFor({ ...core, view: 'cancelled-on-me' }, when, null)).toBe(
			'Ana had to cancel this one'
		);
	});

	it('carries the day when the slot is not today', () => {
		const friday = { ...when, day: 'on Friday' };

		expect(headingFor({ ...core, view: 'open' }, friday, null)).toBe(
			'Ana is free 18:00–19:00 on Friday'
		);
		expect(headingFor({ ...core, view: 'claimed-by-me', contact }, friday, null)).toBe(
			"It's yours — call Ana between 18:00 and 19:00 on Friday"
		);
	});

	it('tells the friend who was too late so, kindly', () => {
		expect(headingFor({ ...core, view: 'taken' }, when, 'lost')).toBe(LOST_RACE_MESSAGE);
	});

	it('has one heading for every slot the viewer cannot see, and one for their own cancelling', () => {
		expect(headingFor(null, null, null)).toBe("That one's gone");
		expect(headingFor(null, null, 'cancelled')).toBe('Cancelled');
	});
});

describe('LOST_RACE_MESSAGE', () => {
	it('is what the slot rules tell the friend who was a moment too late', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' });
		const bob = insertUser(db, { displayName: 'Bob' });
		const niko = insertUser(db, { displayName: 'Niko' });
		addFriendship(db, ana.id, bob.id, NOON);
		addFriendship(db, ana.id, niko.id, NOON);
		const slot = insertSlot(db, ana.id, {}, NOON);

		expect(claimSlot(db, slot.id, bob.id, NOON)).toEqual({ ok: true, value: undefined });
		const late = claimSlot(db, slot.id, niko.id, NOON);

		expect(late.ok).toBe(false);
		expect(!late.ok && late.error).toEqual({ code: 'already_claimed', message: LOST_RACE_MESSAGE });
	});
});
