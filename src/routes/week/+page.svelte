<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { autoRefresh } from '#lib/auto-refresh.ts';
	import { formatTimeRange } from '#lib/time.ts';
	import { HOUR_PX, type BlockStyle } from '#lib/week-layout.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/**
	 * How often the week asks again. Every answer is laid out afresh on the server, so this is
	 * also what moves the "now" line and takes an ended slot off the page.
	 */
	const REFRESH_MS = 30_000;

	onMount(() => autoRefresh(REFRESH_MS));

	/**
	 * A day reached with the keyboard is brought wholly into view. The browser does not do it for
	 * a link that is partly visible: the sliver of the fourth day, or a day half under the hour
	 * labels after tabbing backwards. Only sideways, and only by as much as it takes: the browser
	 * has already brought the link itself into view up and down. Not animated, so there is nothing
	 * for "reduce motion" to switch off. A tap or a click moves nothing.
	 */
	function showFocusedDay(event: FocusEvent & { currentTarget: HTMLElement }): void {
		const link = event.target;
		if (!(link instanceof Element) || !link.matches(':focus-visible')) return;
		const day = link.closest('.day');
		if (!day) return;
		const scroller = event.currentTarget;
		const view = scroller.getBoundingClientRect();
		const box = day.getBoundingClientRect();
		// Where the hour labels end: the same edge the days snap to.
		const left = view.left + (parseFloat(getComputedStyle(scroller).scrollPaddingLeft) || 0);
		if (box.left < left) scroller.scrollBy({ left: box.left - left });
		else if (box.right > view.right) scroller.scrollBy({ left: box.right - view.right });
	}

	/** Where a slot stands, in a word, for the name a screen reader gives its block. */
	const STATE: Record<BlockStyle, string> = {
		open: 'open',
		joinable: 'open to join',
		mine: 'open',
		call: 'call agreed',
		taken: 'taken',
		cancelled: 'cancelled'
	};

	/**
	 * A block with the column to itself, and tall enough for a second line, also says its times.
	 * One of two side by side has room for the name only; the hour lines say when it is.
	 */
	const ROOM_FOR_TIMES_PX = 56;

	const week = $derived(data.week);
	/** The hour lines' labels: "17:00" … "23:00", with their distance from the top in px. */
	const hours = $derived(
		Array.from({ length: week.lastHour - week.firstHour + 1 }, (_, at) => ({
			label: `${String((week.firstHour + at) % 24).padStart(2, '0')}:00`,
			top: at * HOUR_PX
		}))
	);
</script>

<svelte:head>
	<title>This week · Catchup</title>
</svelte:head>

<section class="stack">
	<h1 class="page-title">This week</h1>

	{#if !data.hasFriends}
		<!-- Shown above my own slots too: with no friends, nobody can see those yet. -->
		<div class="card stack">
			<p>
				This is where you see when your friends are free for a call. Only friends see each other's
				times, so start by sending a friend your invite link.
			</p>
			<p><a class="btn btn-primary" href={resolve('/friends')}>Share your invite link</a></p>
		</div>
	{:else if week.empty}
		<div class="card stack">
			<p class="nobody">Nobody's free this week yet</p>
			<p class="muted">Tell your friends when you are.</p>
			<p><a class="btn btn-primary" href={resolve('/new')}>I'm free</a></p>
		</div>
	{/if}

	<!--
		Positions come from the server as px at 60 px an hour and are drawn in rem, so the grid
		grows with the text. A day is a section with a heading and a list of links in time order:
		that, not where a block sits, is what a screen reader goes by. The hour labels and the
		"now" line are for the eye only, since every link's name says its times.
	-->
	<div class="week" style:--height={week.height}>
		<div class="scroller" onfocusin={showFocusedDay}>
			<div class="sheet">
				<div class="axis" aria-hidden="true">
					<div class="hours">
						{#each hours as hour (hour.top)}
							<span style:--top={hour.top}>{hour.label}</span>
						{/each}
					</div>
				</div>

				<!-- The role is not redundant: Safari stops calling it a list once its bullets are gone. -->
				<ol class="days" role="list">
					{#each week.days as day (day.date)}
						<li class="day">
							<section aria-labelledby="day-{day.date}">
								<div class="day-head">
									<h2 id="day-{day.date}">{day.label}</h2>
									{#if day.canPost}
										<a
											class="add"
											href="{resolve('/new')}?day={day.date}"
											aria-label="Add a time, {day.label}"
										>
											<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
												<path d="M12 5v14M5 12h14" />
											</svg>
										</a>
									{/if}
								</div>

								<div class="track">
									{#if day.nowTop !== null}
										<div class="now" style:--top={day.nowTop} aria-hidden="true"></div>
									{/if}
									{#if day.items.length > 0}
										<ul role="list">
											{#each day.items as item (item.kind === 'slot' ? item.id : `more-${item.top}`)}
												<li>
													{#if item.kind === 'slot'}
														<a
															class="block {item.style}"
															href={resolve('/slots/[id]', { id: item.id })}
															aria-label="{item.name}, {formatTimeRange(
																item.startsAt,
																item.endsAt,
																data.tz
															)}, {STATE[item.style]}"
															style:--top={item.top}
															style:--block={item.height}
															style:--lane={item.lane}
															style:--lanes={item.lanes}
														>
															<span class="name">{item.name}</span>
															{#if item.lanes === 1 && item.height >= ROOM_FOR_TIMES_PX}
																<span class="time">
																	{formatTimeRange(item.startsAt, item.endsAt, data.tz)}
																</span>
															{/if}
														</a>
													{:else}
														<!-- No room to draw these: the feed lists every slot. -->
														<a
															class="block more"
															href={resolve('/')}
															aria-label="{item.count} more, see the feed"
															style:--top={item.top}
															style:--block={item.height}
															style:--lane={item.lane}
															style:--lanes={item.lanes}
														>
															+{item.count} more
														</a>
													{/if}
												</li>
											{/each}
										</ul>
									{/if}
								</div>
							</section>
						</li>
					{/each}
				</ol>
			</div>
		</div>
	</div>
</section>

<style>
	.nobody {
		font-size: var(--text-lg);
		font-weight: 700;
	}

	.week {
		/* The hour labels' column, and the day label with its "+" above each day. */
		--gutter: 3rem;
		--head: 4.75rem;
		/* One server px, in rem. */
		--px: calc(1rem / 16);
		/*
		 * A stacking context of its own. The hour labels and the "now" line are raised above the
		 * blocks; without this they would also be raised above the bar at the bottom of the screen
		 * and take the taps meant for it.
		 */
		isolation: isolate;
		/* A day's width is worked out from this box's (see `.day`). */
		container-type: inline-size;
		/* On a phone the grid runs to the screen's edges (but not under a notch). */
		margin-inline: calc(-1 * var(--space-4));
		padding-left: min(var(--space-4), env(safe-area-inset-left));
		padding-right: min(var(--space-4), env(safe-area-inset-right));
	}

	.scroller {
		overflow-x: auto;
		/* Days stop at the hour labels' edge, not under them. */
		scroll-snap-type: x mandatory;
		scroll-padding-left: var(--gutter);
		padding-bottom: var(--space-3);
		overscroll-behavior-x: contain;
	}

	/*
	 * As wide as all seven days, so that the hour labels, which stick to the left of the box they
	 * are in, stay in view all the way to the last day.
	 */
	.sheet {
		display: flex;
		width: max-content;
		min-width: 100%;
	}

	/* Stays put while the days slide under it. */
	.axis {
		position: sticky;
		left: 0;
		z-index: 2;
		flex: none;
		width: var(--gutter);
		padding-top: var(--head);
		background: var(--color-bg);
	}

	.hours {
		position: relative;
		height: calc(var(--height) * var(--px));
	}

	.hours span {
		position: absolute;
		top: calc(var(--top) * var(--px));
		right: var(--space-1);
		color: var(--color-muted);
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
		line-height: 1;
		transform: translateY(-50%);
	}

	.days {
		display: flex;
		flex: 1 0 auto;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	/*
	 * Three days and a sliver of the fourth, so it is plain that there is more to the side.
	 * Never so narrow that two blocks side by side would be under a thumb's width each.
	 */
	.day {
		flex: none;
		width: max(calc((100cqw - var(--gutter)) / 3.25), 6.25rem);
		scroll-snap-align: start;
	}

	.day-head {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: var(--space-1);
		height: var(--head);
		padding-inline: var(--space-1);
	}

	h2 {
		overflow: hidden;
		font-size: var(--text-sm);
		font-weight: 700;
		line-height: 1.5rem;
		text-align: center;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.add {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: var(--tap);
		border: 1px dashed var(--color-border);
		border-radius: var(--radius);
		color: var(--color-accent);
		-webkit-tap-highlight-color: transparent;
	}

	.add:active {
		background: var(--color-accent-soft);
	}

	.add svg {
		fill: none;
		stroke: currentColor;
		stroke-width: 2.4;
		stroke-linecap: round;
	}

	/* A day's column: a line at every hour, and its blocks placed over them. */
	.track {
		position: relative;
		height: calc(var(--height) * var(--px));
		border-bottom: 1px solid var(--color-border);
		border-left: 1px solid var(--color-border);
		background: repeating-linear-gradient(
			to bottom,
			var(--color-border) 0 1px,
			transparent 1px calc(60 * var(--px))
		);
	}

	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.block {
		--width: calc((100% - 3px) / var(--lanes));
		position: absolute;
		top: calc(var(--top) * var(--px));
		left: calc(2px + var(--lane) * var(--width));
		display: flex;
		flex-direction: column;
		width: calc(var(--width) - 1px);
		height: calc(var(--block) * var(--px));
		padding: var(--space-1) 3px;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: 0.5rem;
		background: var(--color-surface);
		color: var(--color-text);
		font-size: var(--text-sm);
		line-height: 1.25;
		text-decoration: none;
		-webkit-tap-highlight-color: transparent;
	}

	.block:active {
		filter: brightness(0.94);
	}

	.block:focus-visible {
		z-index: 1;
	}

	.name {
		overflow: hidden;
		font-weight: 700;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.time {
		overflow: hidden;
		font-variant-numeric: tabular-nums;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* A friend's slot the viewer can take, or a call between two friends they can join. */
	.open,
	.joinable {
		border-color: var(--color-accent);
		background: var(--color-accent-soft);
	}

	/* The viewer's own, nobody has it yet. */
	.mine {
		border-color: var(--color-text);
	}

	/* A call is agreed. */
	.call {
		border-color: var(--color-accent);
		background: var(--color-accent);
		color: var(--color-on-accent);
	}

	/* Nothing for the viewer to do on it. */
	.taken,
	.cancelled {
		background: var(--color-bg);
		color: var(--color-muted);
	}

	.cancelled .name {
		text-decoration: line-through;
	}

	.more {
		align-items: center;
		justify-content: center;
		border-style: dashed;
		background: var(--color-bg);
		color: var(--color-accent);
		font-weight: 600;
		text-align: center;
	}

	.now {
		position: absolute;
		top: calc(var(--top) * var(--px));
		right: 0;
		left: 0;
		z-index: 1;
		height: 2px;
		background: var(--color-danger);
		pointer-events: none;
		transform: translateY(-50%);
	}

	.now::before {
		position: absolute;
		top: 50%;
		left: 0;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--color-danger);
		content: '';
		transform: translateY(-50%);
	}

	/*
	 * A wide screen has room for all seven days, in a wider column than the rest of the app.
	 * From the width at which a day is no narrower than it is on a phone.
	 *
	 * The layout (`src/routes/+layout.svelte`, `.free-button.beside-grid`) repeats this breakpoint
	 * and the value of `--wide` to put the "I'm free" button in the bar, in line with the last
	 * day. Change them in both places; `week.e2e.ts` checks that the two edges meet.
	 */
	@media (min-width: 56rem) {
		.week {
			--wide: min(100vw - 4rem, 70rem);
			width: var(--wide);
			margin-inline: calc((100% - var(--wide)) / 2);
			padding-inline: 0;
		}

		.scroller {
			overflow-x: visible;
		}

		.sheet {
			width: auto;
		}

		.day {
			flex: 1 1 0;
			width: auto;
			min-width: 0;
		}
	}
</style>
