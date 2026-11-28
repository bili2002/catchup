// The maths behind the week screen: which of the next seven days a slot is drawn in, how far down
// its column, how tall, and beside what. Pure functions of the slots, a zone and a moment, so the
// server works the whole picture out and the page only draws it. Safe to import anywhere.
//
// Nothing here knows the slot rules' types. A slot arrives as the few fields the screen may show
// (`weekSlot` picks them), and its `view` is read as a plain string: a view this file has never
// heard of is drawn as "taken", so a new view cannot break the screen.

import { datePartsInZone, zonedTimeToUtc } from '#lib/time.ts';

const MINUTE_MS = 60 * 1000;
const DAY_MINUTES = 24 * 60;

/** Today and the six days after it. */
const WEEK_DAYS = 7;
/** Positions are in px at this many px an hour, so one px is one minute. */
export const HOUR_PX = 60;
/** No block is drawn shorter than a thumb can hit, however short its slot. */
export const MIN_BLOCK_PX = 44;
/** Side by side at most. A phone column is about 100 px wide: a third lane would be unreadable. */
const MAX_LANES = 2;

/** The axis of a week with nothing in it. */
const EMPTY_FIRST_HOUR = 8;
const EMPTY_LAST_HOUR = 23;
/** Room left above the earliest slot and below the latest. */
const AXIS_PAD_HOURS = 1;
/** The axis never covers less than this, or a week with one short slot would be a thin strip. */
const AXIS_MIN_HOURS = 6;

/**
 * How a block is drawn:
 * - `open` — a friend's slot the viewer can take;
 * - `joinable` — a call between two friends the viewer may join, drawn as `open` is;
 * - `mine` — the viewer's own, nobody has it;
 * - `call` — a call is agreed: the viewer's own slot, a friend's they hold, or one they joined;
 * - `taken` — a friend's slot someone else holds, and anything this file does not know;
 * - `cancelled` — a friend's slot the viewer held, which the friend cancelled.
 */
export type BlockStyle = 'open' | 'joinable' | 'mine' | 'call' | 'taken' | 'cancelled';

/** All the week screen may know of one slot. Times are UTC epoch milliseconds. */
export type WeekSlot = {
	id: string;
	/** The owner's display name, "You", or both names of a call the viewer may join. */
	name: string;
	startsAt: number;
	endsAt: number;
	style: BlockStyle;
};

/** Where something is drawn in a day's column: px from the top of the axis, and px tall. */
type Box = { top: number; height: number };

/**
 * One slot's block in one day. `lane` of `lanes` says where across the column: 0 of 1 is the full
 * width, 0 of 2 the left half. A slot that crosses midnight has a block in both days.
 */
export type WeekBlock = WeekSlot & Box & { kind: 'slot'; lane: number; lanes: number };
/**
 * Stands for `count` slots there was no room to draw, in the last lane. The feed lists them all.
 */
export type WeekMore = Box & { kind: 'more'; count: number; lane: number; lanes: number };
export type WeekItem = WeekBlock | WeekMore;

export type WeekDay = {
	/** The calendar date in the zone, "2026-11-28": the value the post screen's day field takes. */
	date: string;
	/** "Today", "Tomorrow", then "Sat 28". */
	label: string;
	/** Where the "now" line goes; `null` on every day but today, and when now is off the axis. */
	nowTop: number | null;
	/** From the top of the column down. */
	items: WeekItem[];
};

export type WeekLayout = {
	/** The axis runs from `firstHour`:00 to `lastHour`:00 (0–24), the same for every day. */
	firstHour: number;
	lastHour: number;
	/** How tall every column is, in px. */
	height: number;
	/** Nothing is drawn on any of the days. */
	empty: boolean;
	/** Always `WEEK_DAYS` of them, today first. */
	days: WeekDay[];
};

/**
 * How the slot rules' `view` is drawn. Any string is accepted, and one that is not listed here
 * (a view added later) is `taken`: muted, and saying nothing the viewer might not be meant to see.
 */
export function blockStyle(view: string): BlockStyle {
	switch (view) {
		case 'open':
			return 'open';
		case 'joinable':
			return 'joinable';
		case 'mine-open':
		case 'mine-released':
			return 'mine';
		case 'mine-claimed':
		case 'claimed-by-me':
		case 'joined':
			return 'call';
		case 'cancelled-on-me':
			return 'cancelled';
		default:
			return 'taken';
	}
}

/**
 * What the week screen is given of a feed row, built field by field so that nothing else on the
 * row (its note, who joined it) can leave with it. The viewer's own slots (the `mine-…` views)
 * are named "You". Who claimed a slot is handed on in one case only: a call the viewer may join
 * (`joinable`) is named after both its people, "Ana & Bob", which is what makes it worth joining.
 * The parameter is the row's shape rather than its type, so that rows keep fitting when the slot
 * rules add views or fields.
 */
export function weekSlot(row: {
	id: string;
	ownerName: string;
	startsAt: number;
	endsAt: number;
	view: string;
	claimerName?: string;
}): WeekSlot {
	const name =
		row.view === 'joinable' && row.claimerName
			? `${row.ownerName} & ${row.claimerName}`
			: row.view.startsWith('mine-')
				? 'You'
				: row.ownerName;
	return {
		id: row.id,
		name,
		startsAt: row.startsAt,
		endsAt: row.endsAt,
		style: blockStyle(row.view)
	};
}

/**
 * The hours the axis covers, from what is drawn: `spans` are the drawn pieces as minutes after
 * midnight on their day's clock.
 *
 * Only the hours that matter: from an hour before the earliest start to an hour after the latest
 * end, in whole hours and never outside 00–24. At least six hours, grown later first and then
 * earlier. With nothing drawn, 08–23. (A slot that crosses midnight ends at 24:00 on one day and
 * starts at 00:00 on the next, so it makes the axis the whole day.)
 */
export function axisHours(spans: readonly { startMinute: number; endMinute: number }[]): {
	firstHour: number;
	lastHour: number;
} {
	if (spans.length === 0) return { firstHour: EMPTY_FIRST_HOUR, lastHour: EMPTY_LAST_HOUR };

	const earliest = Math.min(...spans.map((span) => span.startMinute));
	const latest = Math.max(...spans.map((span) => span.endMinute));
	let firstHour = Math.max(0, Math.floor(earliest / 60) - AXIS_PAD_HOURS);
	let lastHour = Math.min(24, Math.ceil(latest / 60) + AXIS_PAD_HOURS);
	if (lastHour - firstHour < AXIS_MIN_HOURS) {
		lastHour = Math.min(24, firstHour + AXIS_MIN_HOURS);
		firstHour = Math.min(firstHour, lastHour - AXIS_MIN_HOURS);
	}
	return { firstHour, lastHour };
}

function twoDigits(n: number): string {
	return String(n).padStart(2, '0');
}

/** Boxes that touch, directly or through one another, grouped. `boxes` are sorted by `top`. */
function touching<T extends Box>(boxes: readonly T[]): T[][] {
	const groups: T[][] = [];
	let bottom = -Infinity;
	for (const box of boxes) {
		if (box.top >= bottom) groups.push([]);
		groups[groups.length - 1].push(box);
		bottom = Math.max(bottom, box.top + box.height);
	}
	return groups;
}

/** The viewer's own slots and the calls they have agreed: the last a crowd should hide. */
function comesFirst(slot: WeekSlot): boolean {
	return slot.style === 'mine' || slot.style === 'call';
}

/**
 * One day's blocks, side by side where they would cover each other. What decides that is the
 * drawn box, not the slot's time: a short slot is drawn `MIN_BLOCK_PX` tall, so two short slots
 * one after the other sit side by side.
 *
 * Blocks that touch, directly or through one another, are placed together. Each takes the first
 * lane in which it covers nothing already placed: the viewer's own slots and agreed calls
 * first, then the rest, each by start and then in the order given. Where that needs no more than
 * `MAX_LANES`, every block is drawn. Where it needs more, the blocks that fell beyond the last
 * lane are folded, together with the last-lane blocks they touch, into one "+N more" box in the
 * last lane; N is how many slots it stands for.
 *
 * The first lane is never folded, and one of the viewer's own is kept out of it only by another
 * of the viewer's own. So "+N more" never stands for the viewer's slot or call beside a friend's
 * drawn one, unless the viewer is booked twice at that time: then the earlier of the two is drawn.
 */
function inLanes(pieces: readonly (Box & { slot: WeekSlot })[]): WeekItem[] {
	type Placed = (typeof pieces)[number] & { lane: number };
	const byTop = (a: Box, b: Box) => a.top - b.top;
	const covers = (a: Box, b: Box) => a.top < b.top + b.height && b.top < a.top + a.height;
	const lastLane = MAX_LANES - 1;
	const items: WeekItem[] = [];
	const draw = (piece: Placed, lanes: number) =>
		items.push({
			kind: 'slot',
			...piece.slot,
			top: piece.top,
			height: piece.height,
			lane: piece.lane,
			lanes
		});

	// Sorting keeps the order given between equals, here and below.
	for (const group of touching([...pieces].sort(byTop))) {
		const lanes: Placed[][] = [];
		const inOrder = [...group].sort(
			(a, b) => Number(comesFirst(b.slot)) - Number(comesFirst(a.slot)) || byTop(a, b)
		);
		for (const piece of inOrder) {
			let lane = lanes.findIndex((taken) => !taken.some((other) => covers(piece, other)));
			if (lane === -1) lane = lanes.push([]) - 1;
			lanes[lane].push({ ...piece, lane });
		}

		if (lanes.length <= MAX_LANES) {
			for (const piece of lanes.flat()) draw(piece, lanes.length);
			continue;
		}
		for (const piece of lanes.slice(0, lastLane).flat()) draw(piece, MAX_LANES);
		for (const run of touching(lanes.slice(lastLane).flat().sort(byTop))) {
			if (run.every((piece) => piece.lane === lastLane)) {
				for (const piece of run) draw(piece, MAX_LANES);
				continue;
			}
			const bottom = Math.max(...run.map((piece) => piece.top + piece.height));
			items.push({
				kind: 'more',
				count: run.length,
				top: run[0].top,
				height: bottom - run[0].top,
				lane: lastLane,
				lanes: MAX_LANES
			});
		}
	}
	return items.sort((a, b) => byTop(a, b) || a.lane - b.lane);
}

/**
 * The week screen for someone reading at `now` in zone `tz`: the seven calendar days from today,
 * each with its slots as blocks on one wall-clock axis.
 *
 * - A block's top is the wall-clock time its slot starts, its height the minutes the slot lasts
 *   (never less than `MIN_BLOCK_PX`).
 * - A slot that crosses midnight is drawn in both days, each part on its own day.
 * - A slot under way is drawn from its real start. One that began yesterday is drawn from 00:00.
 * - A slot that has ended is not drawn, and neither is anything on the eighth day or later; of a
 *   slot that runs from the seventh day into the eighth, only the seventh day's part is.
 *
 * The axis is the same for all seven days (see `axisHours`). Where slots coincide, the viewer's
 * own and agreed calls take the first lane, and equals keep the order of `slots` (see `inLanes`).
 */
export function weekLayout(slots: readonly WeekSlot[], tz: string, now: number): WeekLayout {
	const today = datePartsInZone(now, tz);
	// One formatter a call: a week needs five labels from it.
	const shortDay = new Intl.DateTimeFormat('en-GB', {
		weekday: 'short',
		day: 'numeric',
		timeZone: tz
	});
	const live = slots.filter((slot) => slot.endsAt > now);

	// Midnight to midnight on the zone's clock, which is 23 or 25 hours when the clocks change.
	const midnights: number[] = [];
	for (let offset = 0; offset <= WEEK_DAYS; offset++) {
		midnights.push(zonedTimeToUtc({ ...today, day: today.day + offset, hour: 0, minute: 0 }, tz));
	}

	const days = midnights.slice(0, WEEK_DAYS).map((dayStart, offset) => {
		const dayEnd = midnights[offset + 1];
		// Noon: a time that exists on every day, whatever the clocks do that night.
		const noon = zonedTimeToUtc({ ...today, day: today.day + offset, hour: 12, minute: 0 }, tz);
		const date = datePartsInZone(noon, tz);
		const parts = shortDay.formatToParts(noon);
		const part = (type: string) => parts.find((found) => found.type === type)?.value ?? '';
		const spans = live.flatMap((slot) => {
			const from = Math.max(slot.startsAt, dayStart);
			const to = Math.min(slot.endsAt, dayEnd);
			if (from >= to) return [];
			const clock = datePartsInZone(from, tz);
			const startMinute = clock.hour * 60 + clock.minute;
			const minutes = Math.round((to - from) / MINUTE_MS);
			return [
				{ slot, startMinute, minutes, endMinute: Math.min(DAY_MINUTES, startMinute + minutes) }
			];
		});
		return {
			date: `${date.year}-${twoDigits(date.month)}-${twoDigits(date.day)}`,
			label:
				offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : `${part('weekday')} ${part('day')}`,
			spans
		};
	});

	const { firstHour, lastHour } = axisHours(days.flatMap((day) => day.spans));
	const axisTop = firstHour * 60;
	const axisHeight = (lastHour - firstHour) * HOUR_PX;
	const nowMinute = today.hour * 60 + today.minute;
	const nowTop = ((nowMinute - axisTop) * HOUR_PX) / 60;

	const drawn = days.map((day, offset) => ({
		date: day.date,
		label: day.label,
		nowTop: offset === 0 && nowTop >= 0 && nowTop <= axisHeight ? nowTop : null,
		items: inLanes(
			day.spans.map((span) => ({
				slot: span.slot,
				top: ((span.startMinute - axisTop) * HOUR_PX) / 60,
				height: Math.max(MIN_BLOCK_PX, (span.minutes * HOUR_PX) / 60)
			}))
		)
	}));

	const bottoms = drawn.flatMap((day) => day.items.map((item) => item.top + item.height));
	return {
		firstHour,
		lastHour,
		// A short slot just before midnight is drawn taller than the time left on the axis.
		height: Math.max(axisHeight, ...bottoms),
		empty: bottoms.length === 0,
		days: drawn
	};
}
