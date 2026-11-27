import { describe, expect, it } from 'vitest';
import { feedSections } from '#lib/feed-sections.ts';
import { zonedTimeToUtc } from '#lib/time.ts';

const SOFIA = 'Europe/Sofia';
const LOS_ANGELES = 'America/Los_Angeles';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A moment on Sofia's clocks in the last week of November 2026 (the 26th is a Thursday). */
function sofia(day: number, hour: number, minute = 0): number {
	return zonedTimeToUtc({ year: 2026, month: 11, day, hour, minute }, SOFIA);
}

/** A slot named for the test's failure output. */
function slot(name: string, startsAt: number) {
	return { name, startsAt };
}

/** The sections as `title: names`, which reads well in a failed assertion. */
function outline(rows: { name: string; startsAt: number }[], tz: string, now: number): string[] {
	return feedSections(rows, tz, now).map(
		(section) => `${section.title}: ${section.rows.map((row) => row.name).join(', ')}`
	);
}

describe('feedSections', () => {
	it('puts slots under way in "Now" and the rest of today in "Later today"', () => {
		const now = sofia(26, 18, 0);
		const rows = [
			slot('began earlier', now - 20 * MINUTE),
			slot('begins this minute', now),
			slot('in a minute', now + MINUTE),
			slot('tonight', sofia(26, 22, 30))
		];

		expect(outline(rows, SOFIA, now)).toEqual([
			'Now: began earlier, begins this minute',
			'Later today: in a minute, tonight'
		]);
	});

	it('goes by the calendar day, not by hours away, on either side of midnight', () => {
		const lateEvening = slot('23:45', sofia(26, 23, 45));
		const afterMidnight = slot('00:30', sofia(27, 0, 30));

		// 23:30: one is a quarter of an hour off, the other an hour off but on another day.
		expect(outline([lateEvening, afterMidnight], SOFIA, sofia(26, 23, 30))).toEqual([
			'Later today: 23:45',
			'Tomorrow: 00:30'
		]);
		// 00:05: the first began yesterday and is still under way, the second is now today's.
		expect(outline([lateEvening, afterMidnight], SOFIA, sofia(27, 0, 5))).toEqual([
			'Now: 23:45',
			'Later today: 00:30'
		]);
	});

	it('cuts the same slots at the same moment differently for two zones', () => {
		// 23:30 on Thursday in Sofia is 13:30 on Thursday in Los Angeles.
		const now = sofia(26, 23, 30);
		const rows = [
			slot('in one hour', now + HOUR),
			slot('in eleven hours', now + 11 * HOUR),
			slot('in thirty-four hours', now + 34 * HOUR)
		];

		expect(outline(rows, SOFIA, now)).toEqual([
			// 00:30 and 10:30 on Friday, 09:30 on Saturday.
			'Tomorrow: in one hour, in eleven hours',
			'Saturday: in thirty-four hours'
		]);
		expect(outline(rows, LOS_ANGELES, now)).toEqual([
			// 14:30 on Thursday, 00:30 and 23:30 on Friday.
			'Later today: in one hour',
			'Tomorrow: in eleven hours, in thirty-four hours'
		]);
	});

	it('names the days after tomorrow by weekday, and a week ahead by date', () => {
		const now = sofia(26, 12, 0);
		const rows = [1, 2, 3, 4, 5, 6, 7].map((days) => slot(`+${days}`, now + days * DAY - HOUR));

		expect(outline(rows, SOFIA, now)).toEqual([
			'Tomorrow: +1',
			'Saturday: +2',
			'Sunday: +3',
			'Monday: +4',
			'Tuesday: +5',
			'Wednesday: +6',
			// Another Thursday: a bare weekday would read as today.
			'Thu 3 Dec: +7'
		]);
	});

	it('orders the sections itself and keeps the given order inside each', () => {
		const now = sofia(26, 18, 0);
		const rows = [
			slot('saturday', sofia(28, 9, 0)),
			slot('tonight, later', sofia(26, 21, 0)),
			slot('tomorrow', sofia(27, 9, 0)),
			slot('under way', now - HOUR),
			slot('tonight, sooner', sofia(26, 19, 0))
		];

		expect(outline(rows, SOFIA, now)).toEqual([
			'Now: under way',
			'Later today: tonight, later, tonight, sooner',
			'Tomorrow: tomorrow',
			'Saturday: saturday'
		]);
	});

	it('hands back the very rows it was given, and no sections for no rows', () => {
		const now = sofia(26, 18, 0);
		const row = { id: 'a', startsAt: now + HOUR, note: 'walking the dog' };

		expect(feedSections([row], SOFIA, now)).toEqual([{ title: 'Later today', rows: [row] }]);
		expect(feedSections([], SOFIA, now)).toEqual([]);
	});
});
