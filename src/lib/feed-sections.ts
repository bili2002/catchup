// How the feed is cut into sections: "Now", "Later today", "Tomorrow", then one per day.

import { dayLabel, dayOffset } from '#lib/time.ts';

/** One heading of the feed and the slots under it. Never empty. */
export type FeedSection<Row> = { title: string; rows: Row[] };

/** Where the "Now" section sorts: before today, whatever day those slots started on. */
const NOW_RANK = -1;

/**
 * The feed's sections for someone reading at `now` in zone `tz`, in reading order:
 *
 * - "Now": slots under way (`startsAt <= now`), also one that began before midnight;
 * - "Later today": the rest of today's;
 * - "Tomorrow", then the weekday ("Friday") for the five days after it, then a short date
 *   ("Thu 3 Dec") from a week ahead on, where a weekday would be mistaken for this week's.
 *
 * A section with no slots is left out. Rows keep the order they came in within a section. Which
 * slots are shown at all (none that ended) is the slot rules' business, not decided here.
 */
export function feedSections<Row extends { startsAt: number }>(
	rows: readonly Row[],
	tz: string,
	now: number
): FeedSection<Row>[] {
	const byRank = new Map<number, FeedSection<Row>>();
	for (const row of rows) {
		const rank = row.startsAt <= now ? NOW_RANK : dayOffset(row.startsAt, tz, now);
		let section = byRank.get(rank);
		if (!section) {
			section = { title: titleFor(rank, row.startsAt, tz, now), rows: [] };
			byRank.set(rank, section);
		}
		section.rows.push(row);
	}
	return [...byRank].sort(([a], [b]) => a - b).map(([, section]) => section);
}

function titleFor(rank: number, startsAt: number, tz: string, now: number): string {
	if (rank === NOW_RANK) return 'Now';
	if (rank === 0) return 'Later today';
	const label = dayLabel(startsAt, tz, now);
	return label.charAt(0).toUpperCase() + label.slice(1);
}
