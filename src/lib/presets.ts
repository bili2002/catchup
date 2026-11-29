// The time maths behind the "I'm free" screen: the one-tap presets and the custom row's lists.
// Pure functions of a moment (`now`, UTC epoch ms) and a zone, so the server, the browser and the
// tests all work out the same thing. Safe to import on the server and in the browser.

import { datePartsInZone, dayLabel, formatTimeRange, zonedTimeToUtc } from '#lib/time.ts';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MINUTES = 24 * 60;

/**
 * The custom row offers start times this many minutes apart. The one place the step is set: the
 * week screen's tappable hours (`#lib/week-layout.ts`) are cut into the same steps.
 */
export const STEP_MINUTES = 15;
/** Today, tomorrow and the five days after. */
const DAYS_OFFERED = 7;
/** "Tonight" starts on a full hour from 18:00 to 21:00. */
const TONIGHT_FIRST_HOUR = 18;
const TONIGHT_LAST_HOUR = 21;

/**
 * The lengths the custom row offers, one chip each. `minutes` is also the value the form posts;
 * `label` is the chip's text, `spoken` its name for screen readers ("30m" would be read as metres).
 */
export const LENGTHS = [
	{ minutes: 30, label: '30m', spoken: '30 minutes' },
	{ minutes: 60, label: '1h', spoken: '1 hour' },
	{ minutes: 90, label: '1½h', spoken: '1 and a half hours' },
	{ minutes: 120, label: '2h', spoken: '2 hours' },
	{ minutes: 180, label: '3h', spoken: '3 hours' }
] as const;
export const DEFAULT_LENGTH_MINUTES = 60;

const NOW_PRESETS = [
	{ id: 'now-30', minutes: 30, name: 'Now · 30 min' },
	{ id: 'now-60', minutes: 60, name: 'Now · 1 hour' }
] as const;
const TONIGHT_VALUE = /^tonight-(\d{1,15})$/;

export type SlotWindow = { startsAt: number; endsAt: number };
export type PresetId = (typeof NOW_PRESETS)[number]['id'] | 'tonight';

export type Preset = SlotWindow & {
	id: PresetId;
	/** What its button posts; `presetWindow` reads it back. */
	value: string;
	/** The button's text, with the clock range in the viewer's zone: "Now · 30 min (17:40–18:10)". */
	label: string;
};

function twoDigits(n: number): string {
	return String(n).padStart(2, '0');
}

/**
 * "Free now" for `minutes`: from the start of the current minute, so the clock time on the
 * button is the time that is stored.
 */
export function nowWindow(minutes: number, now: number): SlotWindow {
	const startsAt = Math.floor(now / MINUTE_MS) * MINUTE_MS;
	return { startsAt, endsAt: startsAt + minutes * MINUTE_MS };
}

/**
 * This evening's hour: from the next full hour in the zone, and not before 18:00, for one hour.
 * A full hour that began within the current minute still counts as next (as "now" does).
 * `null` once that would start after 21:00.
 */
export function tonightWindow(now: number, tz: string): SlotWindow | null {
	const clock = datePartsInZone(now, tz);
	const hour = Math.max(TONIGHT_FIRST_HOUR, clock.minute === 0 ? clock.hour : clock.hour + 1);
	if (hour > TONIGHT_LAST_HOUR) return null;
	const startsAt = zonedTimeToUtc({ ...clock, hour, minute: 0 }, tz);
	return { startsAt, endsAt: startsAt + HOUR_MS };
}

/** True for the start of a full hour from 18:00 to 21:00 of today in the zone. */
function isTonightStart(startsAt: number, now: number, tz: string): boolean {
	const today = datePartsInZone(now, tz);
	for (let hour = TONIGHT_FIRST_HOUR; hour <= TONIGHT_LAST_HOUR; hour++) {
		if (zonedTimeToUtc({ ...today, hour, minute: 0 }, tz) === startsAt) return true;
	}
	return false;
}

/** The presets to offer at `now`, labelled with their clock ranges in the zone. */
export function presets(now: number, tz: string): Preset[] {
	const offered: Preset[] = NOW_PRESETS.map(({ id, minutes, name }) => {
		const window = nowWindow(minutes, now);
		const range = formatTimeRange(window.startsAt, window.endsAt, tz);
		return { ...window, id, value: id, label: `${name} (${range})` };
	});
	const tonight = tonightWindow(now, tz);
	if (tonight) {
		offered.push({
			...tonight,
			id: 'tonight',
			// The hour itself, so a tap posts the hour the button showed even if the page is old.
			value: `tonight-${tonight.startsAt}`,
			label: `Tonight · ${formatTimeRange(tonight.startsAt, tonight.endsAt, tz)}`
		});
	}
	return offered;
}

/**
 * The window a tapped preset stands for, from the `value` its button posted. A "now" preset is
 * worked out from `now`, the moment of the tap. "Tonight" is the hour its button named, which
 * may have begun or passed since the page was made but must be one a button could have named:
 * a full hour from 18:00 to 21:00 of today in the zone. `null` for anything else.
 */
export function presetWindow(
	value: string,
	now: number,
	tz: string
): (SlotWindow & { id: PresetId }) | null {
	const nowPreset = NOW_PRESETS.find((preset) => preset.id === value);
	if (nowPreset) return { id: nowPreset.id, ...nowWindow(nowPreset.minutes, now) };
	const tonight = TONIGHT_VALUE.exec(value);
	if (!tonight) return null;
	const startsAt = Number(tonight[1]);
	if (!isTonightStart(startsAt, now, tz)) return null;
	return { id: 'tonight', startsAt, endsAt: startsAt + HOUR_MS };
}

/**
 * The first step of the custom row that is not in the past, in minutes after midnight in the
 * zone. `DAY_MINUTES` when today has none left (after 23:45).
 */
function nextStepMinutes(now: number, tz: string): number {
	const clock = datePartsInZone(now, tz);
	return Math.ceil((clock.hour * 60 + clock.minute) / STEP_MINUTES) * STEP_MINUTES;
}

/** Minutes after midnight as the clock time the start field lists and posts: 1065 is "17:45". */
export function stepLabel(minutes: number): string {
	return `${twoDigits(Math.floor(minutes / 60))}:${twoDigits(minutes % 60)}`;
}

/** The next start time the custom row can offer, as "HH:MM"; "00:00" once today has none left. */
export function nextStart(now: number, tz: string): string {
	return stepLabel(nextStepMinutes(now, tz) % DAY_MINUTES);
}

export type DayOption = {
	/** The calendar date in the zone, "2026-11-26": what the form posts. */
	value: string;
	/** "Today", "Tomorrow", then the weekday. */
	label: string;
	/** The first start time still ahead on that day, in minutes after midnight; 0 after today. */
	firstStart: number;
};

/**
 * The days the custom row offers: today, tomorrow and the next five by weekday name. Today is
 * left out once it has no start time left.
 */
export function dayOptions(now: number, tz: string): DayOption[] {
	const today = datePartsInZone(now, tz);
	const nextStep = nextStepMinutes(now, tz);
	const days: DayOption[] = [];
	for (let offset = 0; offset < DAYS_OFFERED; offset++) {
		if (offset === 0 && nextStep >= DAY_MINUTES) continue;
		// Noon: a time that exists on every day, whatever the clocks do that night.
		const noon = zonedTimeToUtc({ ...today, day: today.day + offset, hour: 12, minute: 0 }, tz);
		const date = datePartsInZone(noon, tz);
		const label = dayLabel(noon, tz, now);
		days.push({
			value: `${date.year}-${twoDigits(date.month)}-${twoDigits(date.day)}`,
			label: label.charAt(0).toUpperCase() + label.slice(1),
			firstStart: offset === 0 ? nextStep : 0
		});
	}
	return days;
}

/**
 * The day the custom row shows: the first of `wanted` that is one of `days`, else the first day
 * on offer. `wanted` is in order of say: what the person picked on this screen, then what a
 * refused post sent back, then what the address asked for (`/new?day=2026-11-28`). A value that
 * is not on offer (a past date, a date too far ahead, anything else) is passed over.
 */
export function chosenDay(
	days: readonly DayOption[],
	wanted: readonly (string | null | undefined)[]
): DayOption {
	for (const value of wanted) {
		const day = days.find((option) => option.value === value);
		if (day) return day;
	}
	return days[0];
}

/** `value` if it is a day the custom row offers at `now` in the zone, else `null`. */
export function offeredDay(value: string | null, now: number, tz: string): string | null {
	return dayOptions(now, tz).some((option) => option.value === value) ? value : null;
}

/** Start times as "HH:MM", every 15 minutes from `fromMinute` after midnight up to 23:45. */
export function startOptions(fromMinute = 0): string[] {
	const options: string[] = [];
	const first = Math.ceil(fromMinute / STEP_MINUTES) * STEP_MINUTES;
	for (let minutes = first; minutes < DAY_MINUTES; minutes += STEP_MINUTES) {
		options.push(stepLabel(minutes));
	}
	return options;
}

/**
 * `start` ("18:00") if the custom row offers it on `day` at `now` in the zone, else `null`: for a
 * start the address asks for (`/new?day=2026-11-28&start=18:00`, as a tapped time on the week
 * screen links here). `day` must be a day on offer, and `start` one of its start times: on the
 * 15-minute steps, and today not one that has passed. A start with no such day beside it is
 * `null` too.
 */
export function offeredStart(
	start: string | null,
	day: string | null,
	now: number,
	tz: string
): string | null {
	const option = dayOptions(now, tz).find(({ value }) => value === day);
	return option && start !== null && startOptions(option.firstStart).includes(start) ? start : null;
}

/** A time of day ("18:07", or with seconds "18:07:30") in minutes after midnight, else `null`. */
function minutesOfDay(value: string): number | null {
	const time = /^(\d{2}):(\d{2})(?::[0-5]\d(?:\.\d{1,3})?)?$/.exec(value);
	if (!time) return null;
	const [hour, minute] = time.slice(1).map(Number);
	return hour > 23 || minute > 59 ? null : hour * 60 + minute;
}

/**
 * The quarter hour a time of day falls in, as "HH:MM": "18:07" is "18:00". Seconds are allowed
 * (some time fields send "18:07:30"). `null` for anything that is not a time of day.
 */
export function quarterStart(value: string): string | null {
	const minutes = minutesOfDay(value);
	return minutes === null ? null : stepLabel(minutes - (minutes % STEP_MINUTES));
}

/**
 * What the custom row makes of the time its start field posted (`value`) beside `day`, at `now`
 * in the zone: rounded down to the quarter hour (`quarterStart`), it must be a start the row
 * offers on that day (as `offeredStart` checks). Phones' pickers ignore the 15-minute steps, so
 * a time still ahead today whose quarter has begun (17:44 at 17:40) is the next start on offer
 * (17:45). Otherwise `passed` says whether it was refused for being in the past: earlier today,
 * or on a day before the first on offer.
 */
export function postedStart(
	value: string,
	day: string,
	now: number,
	tz: string
): { ok: true; start: string } | { ok: false; passed: boolean } {
	const minutes = minutesOfDay(value);
	if (minutes === null) return { ok: false, passed: false };
	const days = dayOptions(now, tz);
	const option = days.find((offered) => offered.value === day);
	if (option) {
		// Every quarter from the day's first start on is offered (`startOptions`).
		const quarter = minutes - (minutes % STEP_MINUTES);
		if (quarter >= option.firstStart) return { ok: true, start: stepLabel(quarter) };
		// Only today has starts that are not offered: those before the next quarter hour.
		const clock = datePartsInZone(now, tz);
		if (minutes >= clock.hour * 60 + clock.minute) {
			return { ok: true, start: stepLabel(option.firstStart) };
		}
		return { ok: false, passed: true };
	}
	// Dates in this form sort as they fall.
	return { ok: false, passed: /^\d{4}-\d{2}-\d{2}$/.test(day) && day < days[0].value };
}

/**
 * The window the custom row's posted values stand for: `day` ("2026-11-26") and `start`
 * ("18:00") are read as a date and wall-clock time in the zone, and `length` (minutes, one of
 * `LENGTHS`) is how long it lasts. `null` for anything the form does not offer: a date that does
 * not exist, a time off the 15-minute steps, another length. Whether the window is allowed (not
 * in the past, not too far ahead) is the slot rules' question, not this function's.
 */
export function customWindow(
	input: { day: string; start: string; length: string },
	tz: string
): SlotWindow | null {
	const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.day);
	const time = /^(\d{2}):(\d{2})$/.exec(input.start);
	const length = LENGTHS.find(({ minutes }) => String(minutes) === input.length);
	if (!date || !time || !length) return null;

	const [year, month, day] = date.slice(1).map(Number);
	const [hour, minute] = time.slice(1).map(Number);
	if (hour > 23 || minute > 59 || minute % STEP_MINUTES !== 0) return null;
	// A date that does not exist (the 31st of a short month) would roll over into the next month.
	const noon = datePartsInZone(zonedTimeToUtc({ year, month, day, hour: 12, minute: 0 }, tz), tz);
	if (noon.year !== year || noon.month !== month || noon.day !== day) return null;

	const startsAt = zonedTimeToUtc({ year, month, day, hour, minute }, tz);
	return { startsAt, endsAt: startsAt + length.minutes * MINUTE_MS };
}
