import { describe, expect, it } from 'vitest';
import { dayOptions, startOptions } from '#lib/presets.ts';
import { zonedTimeToUtc } from '#lib/time.ts';
import {
	axisHours,
	blockStyle,
	MIN_BLOCK_PX,
	tapHours,
	tappedStart,
	weekLayout,
	weekSlot,
	type BlockStyle,
	type WeekLayout,
	type WeekSlot
} from '#lib/week-layout.ts';

const SOFIA = 'Europe/Sofia';
const LOS_ANGELES = 'America/Los_Angeles';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/**
 * A moment on Sofia's clocks in November 2026 (the 26th is a Thursday). Days past the 30th run
 * on into December: 32 is Wednesday the 2nd.
 */
function sofia(day: number, hour: number, minute = 0): number {
	return zonedTimeToUtc({ year: 2026, month: 11, day, hour, minute }, SOFIA);
}

/** Thursday the 26th, 10:00 in Sofia: the moment most of these tests read the week at. */
const THURSDAY_MORNING = sofia(26, 10);

/** A slot named for the test's failure output. */
function slot(
	name: string,
	startsAt: number,
	endsAt: number,
	style: BlockStyle = 'open'
): WeekSlot {
	return { id: `id-${name}`, name, startsAt, endsAt, style };
}

/**
 * A day's column as lines that read well in a failed assertion: "Ana @60 60px 0/1" is Ana's
 * block 60 px down, 60 px tall, in the first of one lane; "+2 @60 60px 1/2" stands for two slots.
 */
function column(layout: WeekLayout, day: number): string[] {
	return layout.days[day].items.map((item) => {
		const what = item.kind === 'slot' ? item.name : `+${item.count}`;
		return `${what} @${item.top} ${item.height}px ${item.lane}/${item.lanes}`;
	});
}

function axis(layout: WeekLayout): string {
	return `${layout.firstHour}–${layout.lastHour}, ${layout.height}px`;
}

describe('axisHours', () => {
	const span = (from: [number, number], to: [number, number]) => ({
		startMinute: from[0] * 60 + from[1],
		endMinute: to[0] * 60 + to[1]
	});

	it('is 08–23 when nothing is drawn', () => {
		expect(axisHours([])).toEqual({ firstHour: 8, lastHour: 23 });
	});

	it('is 08–23 still with slots inside those hours, however few and wherever', () => {
		expect(axisHours([span([18, 0], [19, 0])])).toEqual({ firstHour: 8, lastHour: 23 });
		expect(axisHours([span([9, 30], [11, 0]), span([18, 0], [21, 15])])).toEqual({
			firstHour: 8,
			lastHour: 23
		});
		// Also right at its edges: no hour of room is added.
		expect(axisHours([span([8, 0], [9, 0])])).toEqual({ firstHour: 8, lastHour: 23 });
		expect(axisHours([span([22, 0], [22, 15])])).toEqual({ firstHour: 8, lastHour: 23 });
		expect(axisHours([span([22, 0], [23, 0])])).toEqual({ firstHour: 8, lastHour: 23 });
	});

	it('grows for a slot outside them, just as far as the slot needs, to the whole hour', () => {
		expect(axisHours([span([6, 30], [7, 30])])).toEqual({ firstHour: 6, lastHour: 23 });
		expect(axisHours([span([7, 0], [8, 0])])).toEqual({ firstHour: 7, lastHour: 23 });
		expect(axisHours([span([22, 30], [23, 1])])).toEqual({ firstHour: 8, lastHour: 24 });
		expect(axisHours([span([5, 59], [6, 30]), span([22, 30], [23, 30])])).toEqual({
			firstHour: 5,
			lastHour: 24
		});
	});

	it('is the whole day for a slot that crosses midnight, and never more', () => {
		expect(axisHours([span([0, 15], [0, 45])])).toEqual({ firstHour: 0, lastHour: 23 });
		expect(axisHours([span([23, 30], [24, 0]), span([0, 0], [0, 30])])).toEqual({
			firstHour: 0,
			lastHour: 24
		});
	});
});

describe('tapHours', () => {
	const clock = (hours: number[]) =>
		hours.map((minutes) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`);

	it('is every hour on the axis for a later day, each from its full hour', () => {
		expect(clock(tapHours(8, 23, 0))).toEqual([
			'8:00',
			'9:00',
			'10:00',
			'11:00',
			'12:00',
			'13:00',
			'14:00',
			'15:00',
			'16:00',
			'17:00',
			'18:00',
			'19:00',
			'20:00',
			'21:00',
			'22:00'
		]);
	});

	it('ends with 23:00 only when the axis reaches midnight, and begins where the axis does', () => {
		expect(clock(tapHours(8, 23, 0)).at(-1)).toBe('22:00');
		expect(clock(tapHours(8, 24, 0)).at(-1)).toBe('23:00');
		expect(clock(tapHours(0, 24, 0))).toHaveLength(24);
		expect(clock(tapHours(0, 24, 0))[0]).toBe('0:00');
	});

	it('has none for a day the post screen does not offer', () => {
		expect(tapHours(8, 23, null)).toEqual([]);
	});

	it('leaves out the hours of today that have passed', () => {
		// 17:00 exactly: the next start on offer is 17:00 itself.
		expect(clock(tapHours(8, 23, 17 * 60)).slice(0, 2)).toEqual(['17:00', '18:00']);
		expect(tapHours(8, 23, 17 * 60)).toHaveLength(6);
	});

	it('starts the hour under way at its first quarter still on offer', () => {
		// 17:01 to 17:15, then 17:31 to 17:45.
		expect(clock(tapHours(8, 23, 17 * 60 + 15)).slice(0, 2)).toEqual(['17:15', '18:00']);
		expect(clock(tapHours(8, 23, 17 * 60 + 45)).slice(0, 2)).toEqual(['17:45', '18:00']);
	});

	it('drops the hour under way once its last quarter has passed', () => {
		// 17:46: the next start is 18:00.
		expect(clock(tapHours(8, 23, 18 * 60))[0]).toBe('18:00');
	});

	it('has none late in the evening, when the starts left are past the end of the axis', () => {
		expect(tapHours(8, 23, 23 * 60)).toEqual([]);
		expect(clock(tapHours(8, 24, 23 * 60 + 45))).toEqual(['23:45']);
	});

	it('agrees with the post screen: every hour holds a start it offers, today and later', () => {
		// 17:40 on Thursday in Sofia.
		const now = sofia(26, 17, 40);
		const [today, tomorrow] = dayOptions(now, SOFIA);
		const label = (minutes: number) =>
			`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

		for (const day of [today, tomorrow]) {
			const offered = startOptions(day.firstStart);
			const hours = tapHours(0, 24, day.firstStart);
			expect(hours.every((from) => offered.includes(label(from)))).toBe(true);
			// And no hour with a start on offer is missing.
			expect(new Set(offered.map((start) => start.slice(0, 2))).size).toBe(hours.length);
		}
		expect(label(tapHours(0, 24, today.firstStart)[0])).toBe('17:45');
	});
});

describe('tappedStart', () => {
	const at18 = 18 * 60;

	it('rounds down to the quarter-hour', () => {
		expect(tappedStart(at18, 0)).toBe(at18);
		expect(tappedStart(at18, 0.249)).toBe(at18);
		expect(tappedStart(at18, 0.25)).toBe(at18 + 15);
		expect(tappedStart(at18, 0.49)).toBe(at18 + 15);
		expect(tappedStart(at18, 0.5)).toBe(at18 + 30);
		expect(tappedStart(at18, 0.75)).toBe(at18 + 45);
		expect(tappedStart(at18, 0.999)).toBe(at18 + 45);
	});

	it('takes a tap on or just past an edge as that edge', () => {
		expect(tappedStart(at18, 1)).toBe(at18 + 45);
		expect(tappedStart(at18, 1.2)).toBe(at18 + 45);
		expect(tappedStart(at18, -0.1)).toBe(at18);
	});

	it('is the top of the hour when the position cannot be worked out', () => {
		// A box with no height: 0 divided by 0.
		expect(tappedStart(at18, NaN)).toBe(at18);
	});

	it('never starts before the first quarter on offer in the hour under way', () => {
		const from = 17 * 60 + 30;
		expect(tappedStart(from, 0)).toBe(from);
		expect(tappedStart(from, 0.4)).toBe(from);
		expect(tappedStart(from, 0.5)).toBe(from);
		expect(tappedStart(from, 0.8)).toBe(from + 15);
	});
});

describe('weekLayout', () => {
	it('shows seven days from today, named "Today", "Tomorrow", then the short day', () => {
		const layout = weekLayout([], SOFIA, THURSDAY_MORNING);

		expect(layout.days.map((day) => day.label)).toEqual([
			'Today',
			'Tomorrow',
			'Sat 28',
			'Sun 29',
			'Mon 30',
			'Tue 1',
			'Wed 2'
		]);
		expect(layout.days.map((day) => day.date)).toEqual([
			'2026-11-26',
			'2026-11-27',
			'2026-11-28',
			'2026-11-29',
			'2026-11-30',
			'2026-12-01',
			'2026-12-02'
		]);
	});

	it('names its days exactly as the post screen’s day field does, in any zone', () => {
		for (const tz of [SOFIA, LOS_ANGELES]) {
			expect(weekLayout([], tz, THURSDAY_MORNING).days.map((day) => day.date)).toEqual(
				dayOptions(THURSDAY_MORNING, tz).map((option) => option.value)
			);
		}
	});

	it('an empty week still has its axis, 08–23, and says it is empty', () => {
		const layout = weekLayout([], SOFIA, THURSDAY_MORNING);

		expect(axis(layout)).toBe('8–23, 900px');
		expect(layout.empty).toBe(true);
		expect(layout.days.every((day) => day.items.length === 0)).toBe(true);
	});

	it('puts a block at its wall-clock start, as tall as its minutes, in its day', () => {
		const layout = weekLayout(
			[slot('Ana', sofia(27, 18), sofia(27, 19, 30))],
			SOFIA,
			THURSDAY_MORNING
		);

		expect(axis(layout)).toBe('8–23, 900px');
		expect(layout.empty).toBe(false);
		expect(column(layout, 1)).toEqual(['Ana @600 90px 0/1']);
		expect(layout.days.filter((day) => day.items.length > 0)).toHaveLength(1);
	});

	it('hands on what it was given about the slot, and nothing else', () => {
		const ana = slot('Ana', sofia(27, 18), sofia(27, 19), 'call');
		const [item] = weekLayout([ana], SOFIA, THURSDAY_MORNING).days[1].items;

		expect(item).toEqual({ kind: 'slot', ...ana, top: 600, height: 60, lane: 0, lanes: 1 });
	});

	it('never draws a block shorter than a thumb can hit', () => {
		const layout = weekLayout(
			[slot('Ana', sofia(27, 18), sofia(27, 18, 10))],
			SOFIA,
			THURSDAY_MORNING
		);

		expect(MIN_BLOCK_PX).toBe(44);
		expect(column(layout, 1)).toEqual(['Ana @600 44px 0/1']);
	});

	it('makes the columns taller when a short slot just before midnight needs the room', () => {
		const layout = weekLayout(
			[slot('Ana', sofia(27, 23, 45), sofia(27, 23, 55))],
			SOFIA,
			THURSDAY_MORNING
		);

		expect(column(layout, 1)).toEqual(['Ana @945 44px 0/1']);
		expect(axis(layout)).toBe('8–24, 989px');
	});

	describe('lanes', () => {
		it('one after the other: each the full width', () => {
			const layout = weekLayout(
				[slot('Ana', sofia(27, 18), sofia(27, 19)), slot('Bob', sofia(27, 19), sofia(27, 20))],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(column(layout, 1)).toEqual(['Ana @600 60px 0/1', 'Bob @660 60px 0/1']);
		});

		it('two at once: side by side', () => {
			const layout = weekLayout(
				[
					slot('Ana', sofia(27, 18), sofia(27, 19)),
					slot('Bob', sofia(27, 18, 30), sofia(27, 19, 30))
				],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(column(layout, 1)).toEqual(['Ana @600 60px 0/2', 'Bob @630 60px 1/2']);
		});

		it('equal starts keep the order they came in', () => {
			const at = [sofia(27, 18), sofia(27, 19)] as const;
			const layout = weekLayout([slot('Bob', ...at), slot('Ana', ...at)], SOFIA, THURSDAY_MORNING);

			expect(column(layout, 1)).toEqual(['Bob @600 60px 0/2', 'Ana @600 60px 1/2']);
		});

		it('what decides is the drawn block: two short slots in a row sit side by side', () => {
			const layout = weekLayout(
				[
					slot('Ana', sofia(27, 18), sofia(27, 18, 20)),
					slot('Bob', sofia(27, 18, 20), sofia(27, 18, 40))
				],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(column(layout, 1)).toEqual(['Ana @600 44px 0/2', 'Bob @620 44px 1/2']);
		});

		it('three at once: the first, and "+2 more" in the second lane', () => {
			const at = [sofia(27, 18), sofia(27, 19)] as const;
			const layout = weekLayout(
				[slot('Ana', ...at), slot('Bob', ...at), slot('Mira', ...at)],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(column(layout, 1)).toEqual(['Ana @600 60px 0/2', '+2 @600 60px 1/2']);
		});

		it('folds only what the crowd touches: an earlier neighbour in the second lane stays', () => {
			const layout = weekLayout(
				[
					slot('Ana', sofia(27, 18), sofia(27, 20)),
					slot('Bob', sofia(27, 18), sofia(27, 19)),
					slot('Mira', sofia(27, 19), sofia(27, 20)),
					slot('Niko', sofia(27, 19, 30), sofia(27, 20, 30))
				],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(column(layout, 1)).toEqual([
				'Ana @600 120px 0/2',
				'Bob @600 60px 1/2',
				// Mira and Niko, from Mira's start to Niko's end.
				'+2 @660 90px 1/2'
			]);
		});

		it('a crowd in the evening leaves the afternoon alone', () => {
			const evening = [sofia(27, 18), sofia(27, 19)] as const;
			const layout = weekLayout(
				[
					slot('Teo', sofia(27, 13), sofia(27, 14)),
					slot('Ana', ...evening),
					slot('Bob', ...evening),
					slot('Mira', ...evening)
				],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(column(layout, 1)).toEqual([
				'Teo @300 60px 0/1',
				'Ana @600 60px 0/2',
				'+2 @600 60px 1/2'
			]);
		});

		describe('the viewer’s own slots and agreed calls take the drawn lane', () => {
			const at = [sofia(27, 18), sofia(27, 19)] as const;

			it('a crowd never folds "You" away while drawing a friend’s open slot', () => {
				const layout = weekLayout(
					[slot('Ana', ...at), slot('Bob', ...at), slot('You', ...at, 'mine')],
					SOFIA,
					THURSDAY_MORNING
				);

				expect(column(layout, 1)).toEqual(['You @600 60px 0/2', '+2 @600 60px 1/2']);
			});

			it('nor a call that is agreed, also when it starts last', () => {
				const layout = weekLayout(
					[
						slot('Ana', sofia(27, 18), sofia(27, 19, 30)),
						slot('Bob', sofia(27, 18, 15), sofia(27, 19, 15)),
						slot('Mira', sofia(27, 18, 30), sofia(27, 19, 30), 'call')
					],
					SOFIA,
					THURSDAY_MORNING
				);

				// Ana and Bob, from Ana's start to her end.
				expect(column(layout, 1)).toEqual(['+2 @600 90px 1/2', 'Mira @630 60px 0/2']);
			});

			it('of two at once it is the one on the left', () => {
				const layout = weekLayout(
					[
						slot('Ana', sofia(27, 18), sofia(27, 19)),
						slot('You', sofia(27, 18, 30), sofia(27, 19, 30), 'mine')
					],
					SOFIA,
					THURSDAY_MORNING
				);

				expect(column(layout, 1)).toEqual(['Ana @600 60px 1/2', 'You @630 60px 0/2']);
			});

			it('taken and cancelled slots get no such place', () => {
				const layout = weekLayout(
					[slot('Ana', ...at), slot('Bob', ...at, 'taken'), slot('Mira', ...at, 'cancelled')],
					SOFIA,
					THURSDAY_MORNING
				);

				expect(column(layout, 1)).toEqual(['Ana @600 60px 0/2', '+2 @600 60px 1/2']);
			});

			it('two of them alone are both drawn; with a third slot there is room for the earlier one only', () => {
				const both = weekLayout(
					[
						slot('Ana', ...at),
						slot('Mira', sofia(27, 18, 30), sofia(27, 19, 30), 'call'),
						slot('You', ...at, 'mine')
					],
					SOFIA,
					THURSDAY_MORNING
				);

				// Two lanes hold two things: "You", and one box standing for the call and Ana's slot.
				expect(column(both, 1)).toEqual(['You @600 60px 0/2', '+2 @600 90px 1/2']);

				const noCrowd = weekLayout(
					[slot('Mira', ...at, 'call'), slot('You', ...at, 'mine')],
					SOFIA,
					THURSDAY_MORNING
				);
				expect(column(noCrowd, 1)).toEqual(['Mira @600 60px 0/2', 'You @600 60px 1/2']);
			});

			it('gives the same answer whatever order the rest came in', () => {
				const you = slot('You', ...at, 'mine');
				const others = [slot('Ana', ...at), slot('Bob', sofia(27, 18, 10), sofia(27, 19, 10))];
				const expected = ['You @600 60px 0/2', '+2 @600 70px 1/2'];

				for (const slots of [
					[you, ...others],
					[...others, you],
					[others[1], you, others[0]]
				]) {
					expect(column(weekLayout(slots, SOFIA, THURSDAY_MORNING), 1)).toEqual(expected);
				}
			});

			it('a crowd elsewhere in the day does not move it', () => {
				const layout = weekLayout(
					[
						slot('You', sofia(27, 13), sofia(27, 14), 'mine'),
						slot('Ana', ...at),
						slot('Bob', ...at),
						slot('Mira', ...at)
					],
					SOFIA,
					THURSDAY_MORNING
				);

				expect(column(layout, 1)).toEqual([
					'You @300 60px 0/1',
					'Ana @600 60px 0/2',
					'+2 @600 60px 1/2'
				]);
			});
		});

		it('lanes are a day’s own business', () => {
			const layout = weekLayout(
				[slot('Ana', sofia(27, 18), sofia(27, 19)), slot('Bob', sofia(28, 18), sofia(28, 19))],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(column(layout, 1)).toEqual(['Ana @600 60px 0/1']);
			expect(column(layout, 2)).toEqual(['Bob @600 60px 0/1']);
		});
	});

	describe('midnight', () => {
		it('a slot that crosses it is drawn in both days, and the axis becomes the whole day', () => {
			const layout = weekLayout(
				[slot('Mira', sofia(27, 23), sofia(28, 1, 30))],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(axis(layout)).toBe('0–24, 1440px');
			expect(column(layout, 1)).toEqual(['Mira @1380 60px 0/1']);
			expect(column(layout, 2)).toEqual(['Mira @0 90px 0/1']);
			// The same slot, so the same link and the same words, in both.
			const [before] = layout.days[1].items;
			const [after] = layout.days[2].items;
			expect(before).toMatchObject({ id: 'id-Mira', startsAt: sofia(27, 23) });
			expect(after).toMatchObject({ id: 'id-Mira', endsAt: sofia(28, 1, 30) });
		});

		it('a slot that began yesterday and is still going is drawn from 00:00 today', () => {
			const layout = weekLayout(
				[slot('Mira', sofia(25, 23, 30), sofia(26, 1))],
				SOFIA,
				sofia(26, 0, 10)
			);

			expect(axis(layout)).toBe('0–23, 1380px');
			expect(column(layout, 0)).toEqual(['Mira @0 60px 0/1']);
			expect(layout.days[0].nowTop).toBe(10);
		});

		it('a slot ending at midnight exactly stays in its own day', () => {
			const layout = weekLayout(
				[slot('Mira', sofia(27, 23), sofia(28, 0))],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(column(layout, 1)).toEqual(['Mira @900 60px 0/1']);
			expect(column(layout, 2)).toEqual([]);
			expect(axis(layout)).toBe('8–24, 960px');
		});
	});

	describe('what has ended, and what is under way', () => {
		const evening = sofia(26, 18);

		it('does not draw a slot that ended earlier today, nor one ending this instant', () => {
			const layout = weekLayout(
				[slot('Ana', sofia(26, 16), sofia(26, 17)), slot('Bob', sofia(26, 17), evening)],
				SOFIA,
				evening
			);

			expect(column(layout, 0)).toEqual([]);
			expect(layout.empty).toBe(true);
			expect(axis(layout)).toBe('8–23, 900px');
		});

		it('draws a slot under way from its real start, with the "now" line across it', () => {
			const layout = weekLayout(
				[slot('Ana', sofia(26, 17, 30), sofia(26, 18, 30))],
				SOFIA,
				evening
			);

			expect(axis(layout)).toBe('8–23, 900px');
			expect(column(layout, 0)).toEqual(['Ana @570 60px 0/1']);
			expect(layout.days[0].nowTop).toBe(600);
		});
	});

	describe('the "now" line', () => {
		it('is on today only', () => {
			const layout = weekLayout(
				[slot('Ana', sofia(27, 9), sofia(27, 12))],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(axis(layout)).toBe('8–23, 900px');
			expect(layout.days.map((day) => day.nowTop)).toEqual([
				120,
				null,
				null,
				null,
				null,
				null,
				null
			]);
		});

		it('is left out when the axis does not reach the present hour', () => {
			const slots = [slot('Ana', sofia(27, 18), sofia(27, 19))];

			// Before 08:00 and after 23:00, with nothing drawn that early or late.
			expect(weekLayout(slots, SOFIA, sofia(26, 7, 59)).days[0].nowTop).toBeNull();
			expect(weekLayout(slots, SOFIA, sofia(26, 8)).days[0].nowTop).toBe(0);
			expect(weekLayout(slots, SOFIA, sofia(26, 23)).days[0].nowTop).toBe(900);
			expect(weekLayout(slots, SOFIA, sofia(26, 23, 1)).days[0].nowTop).toBeNull();
		});
	});

	describe('the seventh day and the eighth', () => {
		// Read on Thursday the 26th: the seventh day is Wednesday 2 December, the eighth Thursday 3.
		it('shows a slot on the seventh day and not one that starts on the eighth', () => {
			const layout = weekLayout(
				[
					slot('Ana', sofia(32, 21), sofia(32, 22)),
					slot('Bob', sofia(33, 9), sofia(33, 10)),
					slot('Mira', sofia(33, 0), sofia(33, 1))
				],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(column(layout, 6)).toEqual(['Ana @780 60px 0/1']);
			expect(layout.days.flatMap((day) => day.items)).toHaveLength(1);
			// The eighth day's slots do not stretch the axis either: no 00:00.
			expect(axis(layout)).toBe('8–23, 900px');
		});

		it('of a slot running from the seventh into the eighth, shows the seventh day’s part', () => {
			const layout = weekLayout(
				[slot('Ana', sofia(32, 23), sofia(33, 1))],
				SOFIA,
				THURSDAY_MORNING
			);

			expect(column(layout, 6)).toEqual(['Ana @900 60px 0/1']);
			expect(axis(layout)).toBe('8–24, 960px');
		});
	});

	it('works in the viewer’s zone: the same slot is another day and hour elsewhere', () => {
		// 01:00 on Friday in Sofia is 15:00 on Thursday in Los Angeles.
		const slots = [slot('Ana', sofia(27, 1), sofia(27, 2))];

		const inSofia = weekLayout(slots, SOFIA, THURSDAY_MORNING);
		expect(axis(inSofia)).toBe('1–23, 1320px');
		expect(column(inSofia, 0)).toEqual([]);
		expect(column(inSofia, 1)).toEqual(['Ana @0 60px 0/1']);

		// The same moment is Thursday 00:00 in Los Angeles.
		const inLosAngeles = weekLayout(slots, LOS_ANGELES, THURSDAY_MORNING);
		expect(inLosAngeles.days[0].date).toBe('2026-11-26');
		expect(axis(inLosAngeles)).toBe('8–23, 900px');
		expect(column(inLosAngeles, 0)).toEqual(['Ana @420 60px 0/1']);
		expect(column(inLosAngeles, 1)).toEqual([]);
		expect(inLosAngeles.days[0].nowTop).toBeNull();
	});

	describe('when the clocks change', () => {
		const at = (month: number, day: number, hour: number, minute = 0, year = 2026) =>
			zonedTimeToUtc({ year, month, day, hour, minute }, SOFIA);

		it('the 25-hour day is one column, and its neighbours start at their own midnights', () => {
			// Sofia's clocks go back from 04:00 to 03:00 on Sunday 25 October 2026.
			const saturday = at(10, 24, 10);
			const layout = weekLayout(
				[
					slot('Ana', at(10, 25, 12), at(10, 25, 13)),
					slot('Bob', at(10, 26, 12), at(10, 26, 13)),
					slot('Mira', at(10, 25, 23, 30), at(10, 26, 0, 30))
				],
				SOFIA,
				saturday
			);

			expect(layout.days.map((day) => day.date)).toEqual([
				'2026-10-24',
				'2026-10-25',
				'2026-10-26',
				'2026-10-27',
				'2026-10-28',
				'2026-10-29',
				'2026-10-30'
			]);
			expect(column(layout, 1)).toEqual(['Ana @720 60px 0/1', 'Mira @1410 44px 0/1']);
			expect(column(layout, 2)).toEqual(['Mira @0 44px 0/1', 'Bob @720 60px 0/1']);
		});

		it('a block’s height is the time that passes, not what the clock faces say', () => {
			// 02:30 to 03:30 by the clock, with the hour from 03:00 lived twice: two hours.
			const start = at(10, 25, 2, 30);
			const layout = weekLayout([slot('Ana', start, start + 2 * HOUR)], SOFIA, at(10, 24, 10));

			// Half an hour down an axis that now begins at 02:00.
			expect(column(layout, 1)).toEqual(['Ana @30 120px 0/1']);
		});

		it('the 23-hour day is split at its real midnight too', () => {
			// Sofia's clocks go forward from 03:00 to 04:00 on Sunday 28 March 2027.
			const layout = weekLayout(
				[slot('Mira', at(3, 28, 23, 30, 2027), at(3, 29, 0, 30, 2027))],
				SOFIA,
				at(3, 27, 10, 0, 2027)
			);

			expect(column(layout, 1)).toEqual(['Mira @1410 44px 0/1']);
			expect(column(layout, 2)).toEqual(['Mira @0 44px 0/1']);
		});
	});
});

describe('blockStyle', () => {
	it('knows the slot rules’ views', () => {
		expect(
			[
				'open',
				'mine-open',
				'mine-released',
				'mine-claimed',
				'claimed-by-me',
				'joined',
				'joinable',
				'taken',
				'cancelled-on-me'
			].map((view) => `${view}: ${blockStyle(view)}`)
		).toEqual([
			'open: open',
			'mine-open: mine',
			'mine-released: mine',
			'mine-claimed: call',
			'claimed-by-me: call',
			'joined: call',
			'joinable: joinable',
			'taken: taken',
			'cancelled-on-me: cancelled'
		]);
	});

	it('draws a view it has never heard of as taken', () => {
		for (const view of ['something-new', 'mine-something-new', '', 'constructor']) {
			expect(blockStyle(view)).toBe('taken');
		}
	});
});

describe('weekSlot', () => {
	const times = { startsAt: sofia(27, 18), endsAt: sofia(27, 19) };

	it('hands on the id, a name, the times and a style, and nothing else on the row', () => {
		const row = {
			id: 'slot-1',
			ownerName: 'Ana',
			...times,
			view: 'mine-claimed',
			note: 'walking the dog, happy to chat',
			claimerName: 'Bob',
			opened: true,
			others: [{ name: 'Mira' }]
		};

		expect(weekSlot(row)).toEqual({ id: 'slot-1', name: 'You', ...times, style: 'call' });
	});

	it('names the owner on a friend’s slot and "You" on the viewer’s own', () => {
		const named = (view: string) =>
			weekSlot({ id: 'slot-1', ownerName: 'Ana', ...times, view }).name;

		expect(['open', 'taken', 'claimed-by-me', 'cancelled-on-me'].map(named)).toEqual([
			'Ana',
			'Ana',
			'Ana',
			'Ana'
		]);
		expect(['mine-open', 'mine-released', 'mine-claimed'].map(named)).toEqual([
			'You',
			'You',
			'You'
		]);
	});

	it('names both people of a call the viewer may join, and hands on no joiner', () => {
		const row = {
			id: 'slot-1',
			ownerName: 'Ana',
			...times,
			view: 'joinable',
			note: 'walking the dog, happy to chat',
			claimerName: 'Bob',
			others: [{ name: 'Mira' }],
			moreCount: 2
		};

		expect(weekSlot(row)).toEqual({ id: 'slot-1', name: 'Ana & Bob', ...times, style: 'joinable' });
	});

	it('names who claimed on no other view: a call the viewer joined is the owner’s, drawn as agreed', () => {
		expect(
			weekSlot({ id: 'slot-1', ownerName: 'Ana', ...times, view: 'joined', claimerName: 'Bob' })
		).toEqual({ id: 'slot-1', name: 'Ana', ...times, style: 'call' });
		expect(
			weekSlot({
				id: 'slot-1',
				ownerName: 'Ana',
				...times,
				view: 'mine-claimed',
				claimerName: 'Bob'
			}).name
		).toBe('You');
	});

	it('gives an unknown view the owner’s name and the taken style', () => {
		expect(weekSlot({ id: 'slot-1', ownerName: 'Ana', ...times, view: 'something-new' })).toEqual({
			id: 'slot-1',
			name: 'Ana',
			...times,
			style: 'taken'
		});
	});
});
