import { describe, expect, it } from 'vitest';
import {
	datePartsInZone,
	dayLabel,
	dayOffset,
	formatTime,
	formatTimeRange,
	isValidTimeZone,
	resolveTimeZone,
	zonedTimeToUtc
} from '#lib/time.ts';

const SOFIA = 'Europe/Sofia';
const NEW_YORK = 'America/New_York';
const LONDON = 'Europe/London';
const HOUR = 60 * 60 * 1000;

describe('isValidTimeZone and resolveTimeZone', () => {
	it('accepts IANA zones and refuses anything else', () => {
		expect(isValidTimeZone(SOFIA)).toBe(true);
		expect(isValidTimeZone('UTC')).toBe(true);
		expect(isValidTimeZone('Mars/Olympus')).toBe(false);
		expect(isValidTimeZone('')).toBe(false);
	});

	it('refuses a bare UTC offset, which Intl would accept', () => {
		for (const offset of ['+01:00', '+0100', '-05:00', '+02']) {
			expect(isValidTimeZone(offset)).toBe(false);
			expect(resolveTimeZone(offset, NEW_YORK)).toBe(NEW_YORK);
		}
		expect(isValidTimeZone('Etc/GMT+1')).toBe(true);
	});

	it('takes an alias as it is given, without renaming it', () => {
		expect(resolveTimeZone('Europe/Kyiv', null)).toBe('Europe/Kyiv');
		expect(resolveTimeZone('Europe/Kiev', null)).toBe('Europe/Kiev');
	});

	it('prefers the cookie, then the stored zone, then UTC', () => {
		expect(resolveTimeZone(SOFIA, NEW_YORK)).toBe(SOFIA);
		expect(resolveTimeZone(undefined, NEW_YORK)).toBe(NEW_YORK);
		expect(resolveTimeZone('not a zone', NEW_YORK)).toBe(NEW_YORK);
		expect(resolveTimeZone(null, null)).toBe('UTC');
		expect(resolveTimeZone('not a zone', 'nor this')).toBe('UTC');
	});
});

describe('formatTimeRange', () => {
	// 26 Nov 2026 16:00–17:00 UTC
	const start = Date.UTC(2026, 10, 26, 16, 0);
	const end = start + HOUR;

	it('renders the same moment in two zones', () => {
		expect(formatTimeRange(start, end, SOFIA)).toBe('18:00–19:00');
		expect(formatTimeRange(start, end, NEW_YORK)).toBe('11:00–12:00');
		expect(formatTimeRange(start, end, 'UTC')).toBe('16:00–17:00');
	});

	it('stays right however many differently spelled zones it has been asked for', () => {
		// More spellings of one zone than the formatter cache holds.
		const spellings = Array.from({ length: 600 }, (_, i) =>
			[...SOFIA]
				.map((char, at) => ((i >> at) & 1 ? char.toUpperCase() : char.toLowerCase()))
				.join('')
		);
		expect(new Set(spellings).size).toBeGreaterThan(200);
		for (const spelling of spellings) {
			expect(formatTimeRange(start, end, spelling)).toBe('18:00–19:00');
			expect(dayLabel(start + 3 * 24 * HOUR, spelling, start)).toBe('Sunday');
		}
		expect(formatTimeRange(start, end, NEW_YORK)).toBe('11:00–12:00');
	});

	it('uses a 24-hour clock with midnight as 00:00', () => {
		expect(formatTime(Date.UTC(2026, 10, 26, 22, 0), SOFIA)).toBe('00:00');
		expect(formatTime(Date.UTC(2026, 10, 26, 7, 5), 'UTC')).toBe('07:05');
	});

	it('follows the clocks across a DST change', () => {
		// London springs forward at 01:00 UTC on 29 March 2026.
		const before = Date.UTC(2026, 2, 29, 0, 30);
		expect(formatTimeRange(before, before + HOUR, LONDON)).toBe('00:30–02:30');
		// New York falls back at 06:00 UTC on 1 November 2026: 01:30 happens twice.
		const first = Date.UTC(2026, 10, 1, 5, 30);
		expect(formatTimeRange(first, first + HOUR, NEW_YORK)).toBe('01:30–01:30');
		expect(formatTimeRange(first, first + 2 * HOUR, NEW_YORK)).toBe('01:30–02:30');
	});
});

describe('dayOffset and dayLabel', () => {
	// Thursday 26 Nov 2026, 21:30 UTC: 23:30 in Sofia, 16:30 in New York.
	const now = Date.UTC(2026, 10, 26, 21, 30);

	it('names the day in the viewer’s zone, not in UTC', () => {
		const inAnHour = now + HOUR;
		expect(dayLabel(inAnHour, SOFIA, now)).toBe('tomorrow');
		expect(dayLabel(inAnHour, NEW_YORK, now)).toBe('today');
		expect(dayOffset(inAnHour, SOFIA, now)).toBe(1);
		expect(dayOffset(inAnHour, NEW_YORK, now)).toBe(0);
	});

	it('uses the weekday from two to six days ahead, then a date', () => {
		const at = (days: number) => now + days * 24 * HOUR;
		expect(dayLabel(at(2), NEW_YORK, now)).toBe('Saturday');
		expect(dayLabel(at(6), NEW_YORK, now)).toBe('Wednesday');
		expect(dayLabel(at(7), NEW_YORK, now)).toBe('Thu 3 Dec');
		expect(dayLabel(at(-1), NEW_YORK, now)).toBe('Wed 25 Nov');
		expect(dayOffset(at(-1), NEW_YORK, now)).toBe(-1);
	});

	it('counts calendar days, not 24-hour blocks, across a DST change', () => {
		// Saturday 28 March 2026 23:30 in London; the next day is 23 hours long.
		const saturdayNight = Date.UTC(2026, 2, 28, 23, 30);
		const sundayNight = Date.UTC(2026, 2, 29, 22, 30); // 23:30 BST, 23 hours later
		const mondayEarly = Date.UTC(2026, 2, 29, 23, 15); // 00:15 BST on Monday
		expect(dayLabel(sundayNight, LONDON, saturdayNight)).toBe('tomorrow');
		expect(dayLabel(mondayEarly, LONDON, saturdayNight)).toBe('Monday');
		expect(dayOffset(mondayEarly, LONDON, saturdayNight)).toBe(2);

		// Sunday 1 November 2026 in New York is 25 hours long.
		const sundayStart = Date.UTC(2026, 10, 1, 4, 5); // 00:05 EDT
		const sundayEnd = Date.UTC(2026, 10, 2, 4, 55); // 23:55 EST, almost 25 hours later
		expect(dayLabel(sundayEnd, NEW_YORK, sundayStart)).toBe('today');
		expect(dayLabel(sundayEnd + 10 * 60 * 1000, NEW_YORK, sundayStart)).toBe('tomorrow');
	});
});

describe('datePartsInZone and zonedTimeToUtc', () => {
	it('reads the calendar date and clock time in a zone', () => {
		const ms = Date.UTC(2026, 10, 26, 22, 5);
		expect(datePartsInZone(ms, SOFIA)).toEqual({
			year: 2026,
			month: 11,
			day: 27,
			hour: 0,
			minute: 5
		});
		expect(datePartsInZone(ms, NEW_YORK)).toEqual({
			year: 2026,
			month: 11,
			day: 26,
			hour: 17,
			minute: 5
		});
	});

	it('turns a wall-clock time into UTC, and back', () => {
		const parts = { year: 2026, month: 11, day: 26, hour: 18, minute: 0 };
		expect(zonedTimeToUtc(parts, SOFIA)).toBe(Date.UTC(2026, 10, 26, 16, 0));
		expect(zonedTimeToUtc(parts, NEW_YORK)).toBe(Date.UTC(2026, 10, 26, 23, 0));
		expect(zonedTimeToUtc(parts, 'UTC')).toBe(Date.UTC(2026, 10, 26, 18, 0));
		expect(datePartsInZone(zonedTimeToUtc(parts, SOFIA), SOFIA)).toEqual(parts);
	});

	it('uses the offset in force on that date, either side of a DST change', () => {
		expect(zonedTimeToUtc({ year: 2026, month: 3, day: 28, hour: 18, minute: 0 }, LONDON)).toBe(
			Date.UTC(2026, 2, 28, 18, 0)
		);
		expect(zonedTimeToUtc({ year: 2026, month: 3, day: 29, hour: 18, minute: 0 }, LONDON)).toBe(
			Date.UTC(2026, 2, 29, 17, 0)
		);
		// Right up against the change: 00:59 GMT, then 02:00 BST one minute later.
		expect(zonedTimeToUtc({ year: 2026, month: 3, day: 29, hour: 0, minute: 59 }, LONDON)).toBe(
			Date.UTC(2026, 2, 29, 0, 59)
		);
		expect(zonedTimeToUtc({ year: 2026, month: 3, day: 29, hour: 2, minute: 0 }, LONDON)).toBe(
			Date.UTC(2026, 2, 29, 1, 0)
		);
	});

	it('moves a skipped time forward and takes the first of a repeated one', () => {
		// 01:30 does not exist in London on 29 March 2026; it becomes 02:30 BST.
		expect(zonedTimeToUtc({ year: 2026, month: 3, day: 29, hour: 1, minute: 30 }, LONDON)).toBe(
			Date.UTC(2026, 2, 29, 1, 30)
		);
		// 01:30 happens twice in London on 25 October and in New York on 1 November 2026.
		expect(zonedTimeToUtc({ year: 2026, month: 10, day: 25, hour: 1, minute: 30 }, LONDON)).toBe(
			Date.UTC(2026, 9, 25, 0, 30)
		);
		expect(zonedTimeToUtc({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, NEW_YORK)).toBe(
			Date.UTC(2026, 10, 1, 5, 30)
		);
	});

	it('rolls an overflowing day or hour over, like tomorrow at 00:30', () => {
		expect(zonedTimeToUtc({ year: 2026, month: 11, day: 30, hour: 24, minute: 30 }, SOFIA)).toBe(
			Date.UTC(2026, 10, 30, 22, 30)
		);
		expect(zonedTimeToUtc({ year: 2026, month: 12, day: 32, hour: 9, minute: 0 }, 'UTC')).toBe(
			Date.UTC(2027, 0, 1, 9, 0)
		);
	});
});
