// Time-zone helpers. Timestamps are UTC epoch milliseconds everywhere; a zone is an IANA name
// ("Europe/Sofia"). Safe to import on the server and in the browser.

const DAY_MS = 24 * 60 * 60 * 1000;
/** One fixed locale, so the server and every browser render the same text. */
const LOCALE = 'en-GB';

/**
 * The cookie in which the layout reports the browser's zone. Written by client script (so not
 * HttpOnly) with the zone name URI-encoded; read on the server with `event.cookies.get`.
 */
export const TZ_COOKIE = 'tz';

/** A calendar date and wall-clock time. `month` is 1–12. */
export type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number };

// Formatters are costly to build, so they are kept, one per kind and zone. The zone can come from
// a cookie, in any casing, so the cache is bounded: when full it simply starts again.
const MAX_CACHED_FORMATS = 200;
const formats = new Map<string, Intl.DateTimeFormat>();

const FORMAT_OPTIONS = {
	parts: {
		hourCycle: 'h23',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric'
	},
	time: { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' },
	weekday: { weekday: 'long' },
	shortDate: { weekday: 'short', day: 'numeric', month: 'short' }
} satisfies Record<string, Intl.DateTimeFormatOptions>;

function formatFor(kind: keyof typeof FORMAT_OPTIONS, tz: string): Intl.DateTimeFormat {
	const key = `${kind} ${tz}`;
	let format = formats.get(key);
	if (!format) {
		if (formats.size >= MAX_CACHED_FORMATS) formats.clear();
		format = new Intl.DateTimeFormat(LOCALE, { ...FORMAT_OPTIONS[kind], timeZone: tz });
		formats.set(key, format);
	}
	return format;
}

function numericParts(ms: number, tz: string): Record<string, number> {
	const parts: Record<string, number> = {};
	for (const part of formatFor('parts', tz).formatToParts(ms)) {
		if (part.type !== 'literal') parts[part.type] = Number(part.value);
	}
	return parts;
}

/**
 * True for a zone name this runtime can render, e.g. what a browser reports. A bare UTC offset
 * ("+01:00") is refused although `Intl` accepts it: it is not a place, so it would be an hour
 * out after the next clock change.
 */
export function isValidTimeZone(tz: string): boolean {
	if (!tz || tz.startsWith('+') || tz.startsWith('-')) return false;
	try {
		new Intl.DateTimeFormat(LOCALE, { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

/**
 * The zone to render in: the browser's `tz` cookie if it is valid, else the person's stored zone,
 * else UTC. Server code reads the answer from `event.locals.tz`; pages get it as `data.tz`.
 */
export function resolveTimeZone(cookieTz?: string | null, userTz?: string | null): string {
	if (cookieTz && isValidTimeZone(cookieTz)) return cookieTz;
	if (userTz && isValidTimeZone(userTz)) return userTz;
	return 'UTC';
}

/** The calendar date and wall-clock time of a timestamp in a zone. */
export function datePartsInZone(ms: number, tz: string): ZonedParts {
	const { year, month, day, hour, minute } = numericParts(ms, tz);
	return { year, month, day, hour, minute };
}

/** How far the zone's wall clock is ahead of UTC at that moment, in ms. */
function offsetAt(ms: number, tz: string): number {
	const p = numericParts(ms, tz);
	const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
	return wall - Math.floor(ms / 1000) * 1000;
}

/**
 * The timestamp at which the zone's clocks show `parts`. `day`, `hour` and `minute` may overflow
 * (day 32, hour 24) and roll over like `Date.UTC`. Around a clock change: a time that happens
 * twice gives the first one; a time that is skipped moves forward by the size of the jump
 * (01:30 on a spring-forward night becomes 02:30).
 */
export function zonedTimeToUtc(parts: ZonedParts, tz: string): number {
	const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
	// The zone's offset on either side of any clock change near this time.
	const candidates = [wall - offsetAt(wall - DAY_MS, tz), wall - offsetAt(wall + DAY_MS, tz)];
	const exact = candidates.filter((ms) => ms + offsetAt(ms, tz) === wall);
	return exact.length > 0 ? Math.min(...exact) : Math.max(...candidates);
}

/** "18:00": 24-hour wall-clock time in a zone. */
export function formatTime(ms: number, tz: string): string {
	return formatFor('time', tz).format(ms);
}

/** "18:00–19:00" (en dash) in a zone. */
export function formatTimeRange(startsAt: number, endsAt: number, tz: string): string {
	return `${formatTime(startsAt, tz)}–${formatTime(endsAt, tz)}`;
}

/**
 * Calendar days from `now` to `ms` in a zone: 0 is today, 1 tomorrow, -1 yesterday. Counts dates,
 * not 24-hour blocks, so it stays right across a clock change.
 */
export function dayOffset(ms: number, tz: string, now: number): number {
	const then = numericParts(ms, tz);
	const today = numericParts(now, tz);
	const days =
		(Date.UTC(then.year, then.month - 1, then.day) -
			Date.UTC(today.year, today.month - 1, today.day)) /
		DAY_MS;
	return Math.round(days);
}

/**
 * How to name the day of `ms` to someone reading at `now` in a zone: "today", "tomorrow", the
 * weekday ("Friday") for the five days after that, and a short date ("Fri 4 Dec") for anything in
 * the past or a week or more ahead, where a bare weekday would be ambiguous. "today" and
 * "tomorrow" are lower case for use mid-sentence; capitalise for a heading.
 */
export function dayLabel(ms: number, tz: string, now: number): string {
	const offset = dayOffset(ms, tz, now);
	if (offset === 0) return 'today';
	if (offset === 1) return 'tomorrow';
	if (offset >= 2 && offset <= 6) return formatFor('weekday', tz).format(ms);
	const parts = formatFor('shortDate', tz).formatToParts(ms);
	const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
	return `${value('weekday')} ${value('day')} ${value('month')}`;
}
