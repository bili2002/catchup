import { describe, expect, it } from 'vitest';
import {
	cancelledMessage,
	claimedMessage,
	postedMessage,
	releasedMessage,
	testMessage,
	whenText
} from '#lib/server/push/messages.ts';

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
			body: 'Tap to see how to reach Bob.',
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

	it('every notification about one slot has the same tag, so the newest replaces the rest', () => {
		const tags = [
			postedMessage(slot, 'UTC', NOW),
			claimedMessage({ ...slot, claimerName: 'Bob' }, 'UTC', NOW),
			releasedMessage({ ...slot, releaserName: 'Bob' }, 'UTC', NOW),
			cancelledMessage(slot, 'UTC', NOW)
		].map((message) => message.tag);
		expect(new Set(tags)).toEqual(new Set(['slot-slot1']));
		expect(postedMessage({ ...slot, id: 'slot2' }, 'UTC', NOW).tag).toBe('slot-slot2');
	});

	it('the test says when it was sent, in the zone of the person who asked', () => {
		expect(testMessage('Europe/Sofia', NOW)).toEqual({
			title: 'Catchup test',
			body: 'Notifications work on this device. Sent at 14:00.',
			tag: 'test',
			url: '/settings/notifications'
		});
	});
});
