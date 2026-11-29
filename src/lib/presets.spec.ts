import { describe, expect, it } from 'vitest';
import {
	chosenDay,
	customWindow,
	dayOptions,
	nextStart,
	nowWindow,
	offeredDay,
	offeredStart,
	postedStart,
	presets,
	presetWindow,
	quarterStart,
	startOptions,
	tonightWindow
} from '#lib/presets.ts';
import { formatTime } from '#lib/time.ts';

const SOFIA = 'Europe/Sofia'; // UTC+2 in November
const NEW_YORK = 'America/New_York'; // UTC-5 in November
const KOLKATA = 'Asia/Kolkata'; // UTC+5:30
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** A moment on Thursday 26 November 2026, given as Sofia's wall clock. */
function sofia(hour: number, minute: number, second = 0): number {
	return Date.UTC(2026, 10, 26, hour - 2, minute, second);
}

/** Ten to midnight in Sofia, ten to five in the afternoon in New York: two calendar days apart soon. */
const LATE = sofia(23, 50, 37);

describe('the "now" presets', () => {
	it('start at the beginning of the current minute', () => {
		expect(nowWindow(30, LATE)).toEqual({
			startsAt: sofia(23, 50),
			endsAt: sofia(23, 50) + 30 * MINUTE
		});
	});

	it('are labelled with their clock range in the zone, across midnight too', () => {
		const [half, hour] = presets(LATE, SOFIA);
		expect(half).toMatchObject({
			id: 'now-30',
			value: 'now-30',
			startsAt: sofia(23, 50),
			endsAt: sofia(23, 50) + 30 * MINUTE,
			label: 'Now · 30 min (23:50–00:20)'
		});
		expect(hour).toMatchObject({
			id: 'now-60',
			endsAt: sofia(23, 50) + HOUR,
			label: 'Now · 1 hour (23:50–00:50)'
		});
	});

	it('are the same moment under another zone, with that zone’s clock on the label', () => {
		const [half, hour] = presets(LATE, NEW_YORK);
		expect(half.startsAt).toBe(sofia(23, 50));
		expect(half.label).toBe('Now · 30 min (16:50–17:20)');
		expect(hour.label).toBe('Now · 1 hour (16:50–17:50)');
	});
});

describe('the "tonight" preset', () => {
	it.each([
		{ at: [0, 10], starts: 18 },
		{ at: [17, 40], starts: 18 },
		{ at: [18, 0], starts: 18 },
		{ at: [18, 0, 59], starts: 18 },
		{ at: [18, 1], starts: 19 },
		{ at: [20, 59], starts: 21 },
		{ at: [21, 0], starts: 21 }
	])('at $at is the hour from $starts:00', ({ at, starts }) => {
		const [hour, minute, second] = at;
		expect(tonightWindow(sofia(hour, minute, second), SOFIA)).toEqual({
			startsAt: sofia(starts, 0),
			endsAt: sofia(starts + 1, 0)
		});
	});

	it.each([
		[21, 1],
		[22, 0],
		[23, 59]
	])('is gone at %i:%i, when it would start after 21:00', (hour, minute) => {
		expect(tonightWindow(sofia(hour, minute), SOFIA)).toBeNull();
		expect(presets(sofia(hour, minute), SOFIA).map((preset) => preset.id)).toEqual([
			'now-30',
			'now-60'
		]);
	});

	it('is each zone’s own evening for the same moment', () => {
		const now = sofia(17, 40); // 10:40 in New York
		expect(tonightWindow(now, SOFIA)?.startsAt).toBe(Date.UTC(2026, 10, 26, 16, 0));
		expect(tonightWindow(now, NEW_YORK)?.startsAt).toBe(Date.UTC(2026, 10, 26, 23, 0));
		expect(presets(now, SOFIA).at(-1)?.label).toBe('Tonight · 18:00–19:00');
		expect(presets(now, NEW_YORK).at(-1)?.label).toBe('Tonight · 18:00–19:00');
	});

	it('is today’s evening in a zone that is already past midnight, and gone in one that is not', () => {
		const now = Date.UTC(2026, 10, 26, 4, 30); // 06:30 on the 26th in Sofia, 23:30 on the 25th in New York
		expect(tonightWindow(now, SOFIA)?.startsAt).toBe(Date.UTC(2026, 10, 26, 16, 0));
		expect(tonightWindow(now, NEW_YORK)).toBeNull();
	});

	it('starts on a full hour of the local clock in a half-hour zone', () => {
		const now = Date.UTC(2026, 10, 26, 12, 45); // 18:15 in Kolkata
		const tonight = presets(now, KOLKATA).at(-1);
		expect(tonight?.startsAt).toBe(Date.UTC(2026, 10, 26, 13, 30));
		expect(tonight?.label).toBe('Tonight · 19:00–20:00');
	});

	it('posts the hour it names', () => {
		const tonight = presets(sofia(17, 40), SOFIA).at(-1);
		expect(tonight).toMatchObject({ id: 'tonight', value: `tonight-${sofia(18, 0)}` });
	});
});

describe('presetWindow', () => {
	it('reads back every preset on offer, in each zone', () => {
		const now = sofia(17, 40, 12);
		for (const tz of [SOFIA, NEW_YORK]) {
			const offered = presets(now, tz);
			expect(offered).toHaveLength(3);
			for (const preset of offered) {
				expect(presetWindow(preset.value, now, tz)).toEqual({
					id: preset.id,
					startsAt: preset.startsAt,
					endsAt: preset.endsAt
				});
			}
		}
	});

	it('works out "now" at the tap, but keeps the hour a "tonight" button named', () => {
		const shown = presets(sofia(17, 55), SOFIA);
		const tapped = sofia(18, 2, 30);
		expect(presetWindow(shown[0].value, tapped, SOFIA)).toMatchObject({
			startsAt: sofia(18, 2),
			endsAt: sofia(18, 32)
		});
		expect(presetWindow(shown[2].value, tapped, SOFIA)).toMatchObject({
			id: 'tonight',
			startsAt: sofia(18, 0),
			endsAt: sofia(19, 0)
		});
		// Also once that hour is over: saying so is the slot rules' job.
		expect(presetWindow(shown[2].value, sofia(23, 30), SOFIA)).toMatchObject({ id: 'tonight' });
	});

	it('takes as "tonight" only a full hour from 18:00 to 21:00 of today in the zone', () => {
		const now = sofia(17, 40);
		const tonight = (startsAt: number, tz = SOFIA) => presetWindow(`tonight-${startsAt}`, now, tz);
		for (const hour of [18, 19, 20, 21]) {
			expect(tonight(sofia(hour, 0))).toEqual({
				id: 'tonight',
				startsAt: sofia(hour, 0),
				endsAt: sofia(hour + 1, 0)
			});
		}
		expect(tonight(sofia(17, 0))).toBeNull();
		expect(tonight(sofia(22, 0))).toBeNull();
		expect(tonight(sofia(18, 30))).toBeNull();
		expect(tonight(sofia(18, 0) + 1)).toBeNull();
		expect(tonight(sofia(18, 0, 23))).toBeNull();
		// Tomorrow's and yesterday's evenings are not tonight.
		expect(tonight(sofia(18, 0) + 24 * HOUR)).toBeNull();
		expect(tonight(sofia(18, 0) - 24 * HOUR)).toBeNull();
		// 18:00 in Sofia is 11:00 in New York, and 21:30 in Kolkata.
		expect(tonight(sofia(18, 0), NEW_YORK)).toBeNull();
		expect(tonight(sofia(18, 0), KOLKATA)).toBeNull();
	});

	it.each(['', 'now', 'now-45', 'tonight', 'tonight-', 'tonight-abc', 'tonight--5', 'tonight-1e3'])(
		'refuses %j',
		(value) => {
			expect(presetWindow(value, LATE, SOFIA)).toBeNull();
		}
	);
});

describe('dayOptions', () => {
	it('names today, tomorrow and five weekdays, by the zone’s calendar', () => {
		expect(dayOptions(LATE, NEW_YORK)).toEqual([
			{ value: '2026-11-26', label: 'Today', firstStart: 17 * 60 },
			{ value: '2026-11-27', label: 'Tomorrow', firstStart: 0 },
			{ value: '2026-11-28', label: 'Saturday', firstStart: 0 },
			{ value: '2026-11-29', label: 'Sunday', firstStart: 0 },
			{ value: '2026-11-30', label: 'Monday', firstStart: 0 },
			{ value: '2026-12-01', label: 'Tuesday', firstStart: 0 },
			{ value: '2026-12-02', label: 'Wednesday', firstStart: 0 }
		]);
	});

	it('leaves today out once it has no start time left', () => {
		const days = dayOptions(LATE, SOFIA);
		expect(days.map((day) => day.label)).toEqual([
			'Tomorrow',
			'Saturday',
			'Sunday',
			'Monday',
			'Tuesday',
			'Wednesday'
		]);
		expect(days[0]).toEqual({ value: '2026-11-27', label: 'Tomorrow', firstStart: 0 });
	});

	it('keeps today while one start time is left', () => {
		expect(dayOptions(sofia(23, 40), SOFIA)[0]).toEqual({
			value: '2026-11-26',
			label: 'Today',
			firstStart: 23 * 60 + 45
		});
	});

	it('rolls over the end of a year', () => {
		const now = Date.UTC(2026, 11, 30, 8, 0); // 10:00 on Wednesday 30 December in Sofia
		expect(dayOptions(now, SOFIA).map((day) => day.value)).toEqual([
			'2026-12-30',
			'2026-12-31',
			'2027-01-01',
			'2027-01-02',
			'2027-01-03',
			'2027-01-04',
			'2027-01-05'
		]);
	});

	it('lists each date once across a clock change', () => {
		const now = Date.UTC(2027, 2, 26, 21, 30); // 23:30 on Friday; the clocks go forward on Sunday
		expect(dayOptions(now, SOFIA).map((day) => `${day.label} ${day.value}`)).toEqual([
			'Today 2027-03-26',
			'Tomorrow 2027-03-27',
			'Sunday 2027-03-28',
			'Monday 2027-03-29',
			'Tuesday 2027-03-30',
			'Wednesday 2027-03-31',
			'Thursday 2027-04-01'
		]);
	});
});

describe('chosenDay and offeredDay', () => {
	const noon = sofia(12, 0);
	const days = dayOptions(noon, SOFIA);
	const picked = (...wanted: (string | null | undefined)[]) => chosenDay(days, wanted).value;

	it('takes what the person picked before what a refused post sent back, and that before the address', () => {
		expect(picked('2026-11-30', '2026-11-29', '2026-11-28')).toBe('2026-11-30');
		expect(picked(undefined, '2026-11-29', '2026-11-28')).toBe('2026-11-29');
		expect(picked(undefined, undefined, '2026-11-28')).toBe('2026-11-28');
	});

	it('falls back to the first day on offer', () => {
		expect(picked()).toBe('2026-11-26');
		expect(picked(undefined, undefined, null)).toBe('2026-11-26');
	});

	it('passes over a value that is not on offer and takes the next', () => {
		// Yesterday, the eighth day, a date that does not exist, and not a date at all.
		for (const refused of ['2026-11-25', '2026-12-03', '2026-11-31', 'tomorrow', '']) {
			expect(picked(refused, undefined, '2026-11-28')).toBe('2026-11-28');
			expect(picked(undefined, undefined, refused)).toBe('2026-11-26');
		}
	});

	it('gives today up once the list no longer has it', () => {
		expect(chosenDay(dayOptions(LATE, SOFIA), ['2026-11-26', undefined, '2026-11-28']).value).toBe(
			'2026-11-28'
		);
		expect(chosenDay(dayOptions(LATE, SOFIA), ['2026-11-26']).value).toBe('2026-11-27');
	});

	it('offeredDay keeps a day on offer in the zone and refuses the rest', () => {
		expect(offeredDay('2026-11-26', noon, SOFIA)).toBe('2026-11-26');
		expect(offeredDay('2026-12-02', noon, SOFIA)).toBe('2026-12-02');
		expect(offeredDay('2026-12-03', noon, SOFIA)).toBeNull();
		expect(offeredDay('2026-11-25', noon, SOFIA)).toBeNull();
		expect(offeredDay('<script>', noon, SOFIA)).toBeNull();
		expect(offeredDay(null, noon, SOFIA)).toBeNull();
		// 23:50 in Sofia: today has no start time left there, and is still on offer in New York.
		expect(offeredDay('2026-11-26', LATE, SOFIA)).toBeNull();
		expect(offeredDay('2026-11-26', LATE, NEW_YORK)).toBe('2026-11-26');
	});
});

describe('startOptions and nextStart', () => {
	it('lists the whole day in 15-minute steps', () => {
		const all = startOptions();
		expect(all).toHaveLength(96);
		expect(all.slice(0, 3)).toEqual(['00:00', '00:15', '00:30']);
		expect(all.at(-1)).toBe('23:45');
	});

	it('starts at the first step that is not in the past', () => {
		expect(startOptions(17 * 60 + 40)[0]).toBe('17:45');
		expect(startOptions(17 * 60 + 45)[0]).toBe('17:45');
		expect(startOptions(23 * 60 + 45)).toEqual(['23:45']);
		expect(startOptions(24 * 60)).toEqual([]);
	});

	it('agrees with the first start of today', () => {
		const now = sofia(17, 40);
		expect(nextStart(now, SOFIA)).toBe('17:45');
		expect(startOptions(dayOptions(now, SOFIA)[0].firstStart)[0]).toBe('17:45');
		expect(nextStart(sofia(17, 45, 30), SOFIA)).toBe('17:45');
		expect(nextStart(now, NEW_YORK)).toBe('10:45');
	});

	it('wraps to midnight once today has none left', () => {
		expect(nextStart(LATE, SOFIA)).toBe('00:00');
	});
});

describe('offeredStart', () => {
	// 17:40 on Thursday the 26th in Sofia: today's list begins at 17:45.
	const now = sofia(17, 40);
	const TODAY = '2026-11-26';
	const TOMORROW = '2026-11-27';

	it('keeps a start the form lists for that day', () => {
		expect(offeredStart('18:00', TOMORROW, now, SOFIA)).toBe('18:00');
		expect(offeredStart('18:15', TOMORROW, now, SOFIA)).toBe('18:15');
		expect(offeredStart('00:00', TOMORROW, now, SOFIA)).toBe('00:00');
		expect(offeredStart('23:45', TOMORROW, now, SOFIA)).toBe('23:45');
		// The seventh day, the last on offer.
		expect(offeredStart('09:30', '2026-12-02', now, SOFIA)).toBe('09:30');
	});

	it('refuses a time that has passed today, and keeps the first one left', () => {
		expect(offeredStart('17:30', TODAY, now, SOFIA)).toBeNull();
		expect(offeredStart('08:00', TODAY, now, SOFIA)).toBeNull();
		expect(offeredStart('17:45', TODAY, now, SOFIA)).toBe('17:45');
		// The quarter that began within this minute is still listed, as "now" is.
		expect(offeredStart('17:45', TODAY, sofia(17, 45, 30), SOFIA)).toBe('17:45');
		expect(offeredStart('17:45', TODAY, sofia(17, 46), SOFIA)).toBeNull();
		// The same clock time is fine on a later day.
		expect(offeredStart('08:00', TOMORROW, now, SOFIA)).toBe('08:00');
	});

	it('reads the day in the zone', () => {
		// 17:40 in Sofia is 10:40 in New York.
		expect(offeredStart('11:00', TODAY, now, NEW_YORK)).toBe('11:00');
		expect(offeredStart('11:00', TODAY, now, SOFIA)).toBeNull();
	});

	it('refuses anything off the 15-minute steps, and anything that is not a time', () => {
		for (const start of ['18:10', '18:00:00', '18', '6:00', '24:00', '25:00', '<script>', '']) {
			expect(offeredStart(start, TOMORROW, now, SOFIA)).toBeNull();
		}
		expect(offeredStart(null, TOMORROW, now, SOFIA)).toBeNull();
	});

	it('refuses any start without a day on offer beside it', () => {
		expect(offeredStart('18:00', null, now, SOFIA)).toBeNull();
		expect(offeredStart('18:00', '2026-11-25', now, SOFIA)).toBeNull();
		expect(offeredStart('18:00', '2026-12-03', now, SOFIA)).toBeNull();
		expect(offeredStart('18:00', 'tomorrow', now, SOFIA)).toBeNull();
		// 23:50: today has no start left, so it is not a day on offer.
		expect(offeredStart('23:45', TODAY, LATE, SOFIA)).toBeNull();
	});
});

describe('quarterStart', () => {
	it('rounds a time of day down to its quarter hour', () => {
		expect(quarterStart('18:00')).toBe('18:00');
		expect(quarterStart('18:07')).toBe('18:00');
		expect(quarterStart('18:14')).toBe('18:00');
		expect(quarterStart('18:15')).toBe('18:15');
		expect(quarterStart('18:59')).toBe('18:45');
		expect(quarterStart('00:01')).toBe('00:00');
		expect(quarterStart('23:59')).toBe('23:45');
	});

	it('takes seconds, as some time fields send them', () => {
		expect(quarterStart('18:29:59')).toBe('18:15');
		expect(quarterStart('18:30:00.000')).toBe('18:30');
	});

	it.each([
		'',
		'1800',
		'8:00',
		'24:00',
		'18:60',
		'18:00:',
		'18:30:60',
		'18:30:99',
		'soon',
		'18:00 '
	])('refuses %j', (value) => {
		expect(quarterStart(value)).toBeNull();
	});
});

describe('postedStart', () => {
	// 17:40 on Thursday the 26th in Sofia: today's starts begin at 17:45.
	const now = sofia(17, 40);
	const TODAY = '2026-11-26';
	const TOMORROW = '2026-11-27';

	it('takes the quarter hour a time falls in, when the form offers it on that day', () => {
		expect(postedStart('18:00', TOMORROW, now, SOFIA)).toEqual({ ok: true, start: '18:00' });
		expect(postedStart('18:10', TOMORROW, now, SOFIA)).toEqual({ ok: true, start: '18:00' });
		expect(postedStart('08:44', TOMORROW, now, SOFIA)).toEqual({ ok: true, start: '08:30' });
		expect(postedStart('17:59', TODAY, now, SOFIA)).toEqual({ ok: true, start: '17:45' });
		expect(postedStart('23:59', TODAY, now, SOFIA)).toEqual({ ok: true, start: '23:45' });
	});

	it('takes the next start on offer for a time still ahead today whose quarter has begun', () => {
		// Phones' pickers ignore the steps: 17:44 at 17:40 is ahead, though 17:30 has passed.
		for (const value of ['17:40', '17:44', '17:44:59']) {
			expect(postedStart(value, TODAY, now, SOFIA)).toEqual({ ok: true, start: '17:45' });
		}
		// The minute under way counts as ahead, as the "now" presets start in it.
		expect(postedStart('17:40', TODAY, sofia(17, 40, 59), SOFIA)).toEqual({
			ok: true,
			start: '17:45'
		});
	});

	it('refuses a start that has passed today', () => {
		for (const value of ['08:00', '17:30', '17:39', '17:39:59']) {
			expect(postedStart(value, TODAY, now, SOFIA)).toEqual({ ok: false, passed: true });
		}
		// A day before the first on offer: yesterday, and today once it has no start left.
		expect(postedStart('18:00', '2026-11-25', now, SOFIA)).toEqual({ ok: false, passed: true });
		expect(postedStart('23:59', TODAY, LATE, SOFIA)).toEqual({ ok: false, passed: true });
	});

	it('refuses anything else without calling it passed', () => {
		const refused = { ok: false, passed: false };
		// Not a time, no day, not a day, and a day after the last on offer.
		expect(postedStart('soon', TOMORROW, now, SOFIA)).toEqual(refused);
		expect(postedStart('', TODAY, now, SOFIA)).toEqual(refused);
		expect(postedStart('18:00', '', now, SOFIA)).toEqual(refused);
		expect(postedStart('18:00', 'tomorrow', now, SOFIA)).toEqual(refused);
		expect(postedStart('18:00', '2026-12-03', now, SOFIA)).toEqual(refused);
	});

	it('works in the viewer’s zone', () => {
		// 17:40 in Sofia is 10:40 in New York: 11:00 there today is still ahead.
		expect(postedStart('11:05', TODAY, now, NEW_YORK)).toEqual({ ok: true, start: '11:00' });
		expect(postedStart('11:05', TODAY, now, SOFIA)).toEqual({ ok: false, passed: true });
	});
});

describe('customWindow', () => {
	const evening = { day: '2026-11-27', start: '18:00', length: '60' };

	it('reads the day and time as the zone’s wall clock', () => {
		expect(customWindow(evening, SOFIA)).toEqual({
			startsAt: Date.UTC(2026, 10, 27, 16, 0),
			endsAt: Date.UTC(2026, 10, 27, 17, 0)
		});
		expect(customWindow(evening, NEW_YORK)).toEqual({
			startsAt: Date.UTC(2026, 10, 27, 23, 0),
			endsAt: Date.UTC(2026, 10, 28, 0, 0)
		});
	});

	it('takes each length of the chips', () => {
		for (const minutes of [30, 60, 90, 120, 180]) {
			const window = customWindow({ ...evening, length: String(minutes) }, SOFIA);
			expect(window!.endsAt - window!.startsAt).toBe(minutes * MINUTE);
		}
	});

	it('runs past midnight when the length takes it there', () => {
		const late = customWindow({ day: '2026-11-26', start: '23:30', length: '90' }, SOFIA);
		expect(late).toEqual({ startsAt: sofia(23, 30), endsAt: sofia(23, 30) + 90 * MINUTE });
		expect(formatTime(late!.endsAt, SOFIA)).toBe('01:00');
	});

	it('counts the length in real time on the night the clocks go forward', () => {
		// Sunday 28 March 2027 in Sofia: 03:00 becomes 04:00.
		const night = customWindow({ day: '2027-03-28', start: '02:00', length: '120' }, SOFIA);
		expect(night).toEqual({
			startsAt: Date.UTC(2027, 2, 28, 0, 0),
			endsAt: Date.UTC(2027, 2, 28, 2, 0)
		});
		expect(formatTime(night!.endsAt, SOFIA)).toBe('05:00');
		// A time the clocks skip moves forward by the jump.
		const skipped = customWindow({ day: '2027-03-28', start: '03:30', length: '30' }, SOFIA);
		expect(formatTime(skipped!.startsAt, SOFIA)).toBe('04:30');
	});

	it.each([
		{ ...evening, day: '' },
		{ ...evening, day: '27-11-2026' },
		{ ...evening, day: '2026-13-01' },
		{ ...evening, day: '2026-02-30' },
		{ ...evening, day: '2026-11-00' },
		{ ...evening, start: '' },
		{ ...evening, start: '1800' },
		{ ...evening, start: '24:00' },
		{ ...evening, start: '18:60' },
		{ ...evening, start: '18:07' },
		{ ...evening, length: '' },
		{ ...evening, length: '7' },
		// The lengths the old list had and the chips do not.
		{ ...evening, length: '45' },
		{ ...evening, length: '60.0' }
	])('refuses $day $start for $length', (input) => {
		expect(customWindow(input, SOFIA)).toBeNull();
	});
});
