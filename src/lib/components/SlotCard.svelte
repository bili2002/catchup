<!--
	@component
	One slot in the feed: who is free and when (the largest text), their note in italics, and one
	line saying where the slot stands for the viewer. For a friend's open slot that line is the
	Claim button; a call between two friends that the viewer may join gets a Join button under it.

	The whole card opens the slot's page. A button cannot sit inside a link, so the link is the
	name-and-time line stretched over the card, and the Claim form lies on top of it. The form is a
	plain post to the slot page's `?/claim`, which answers every outcome with that page; it works
	before the page's scripts have loaded. Join is not a post but a second link to the slot's page:
	nobody joins without passing the one screen that says who will call and what a group call
	shows of the people on it.

	Props:
	- `row` — the slot as the slot rules show it to this viewer.
	- `tz` — the viewer's zone, for the times.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import type { FeedRow } from '#lib/server/slots/index.ts';
	import { formatTimeRange } from '#lib/time.ts';

	type Props = { row: FeedRow; tz: string };

	let { row, tz }: Props = $props();

	/** Where the slot stands, in words. `null` for the one state that gets a button instead. */
	function stateLine(slot: FeedRow): string | null {
		switch (slot.view) {
			case 'open':
				return null;
			case 'mine-open':
				return 'Open to your friends';
			case 'mine-claimed':
				// Once anyone has joined, the owner starts the call (see `headingFor`).
				return slot.others.length > 0 ? 'You start the call' : `${slot.claimerName} will call you`;
			case 'mine-released':
				return `${slot.releaserName} can't make it — open again`;
			case 'claimed-by-me':
				return slot.others.length > 0 ? "You're in" : `You're calling ${slot.ownerName}`;
			case 'joinable':
				// The owner's name is the card's heading. Who else joined is on the slot's page.
				return `Catching up with ${slot.claimerName}`;
			case 'joined':
				return "You're in";
			case 'taken':
				// Who took it is not said, and the slot rules do not send it.
				return 'Taken';
			case 'cancelled-on-me':
				return `${slot.ownerName} had to cancel this one`;
		}
	}

	const href = $derived(resolve('/slots/[id]', { id: row.id }));
	/** The id of the name-and-time link, which is what says which slot a "Claim" button claims. */
	const whoId = $derived(`slot-${row.id}`);
	const mine = $derived(
		row.view === 'mine-open' || row.view === 'mine-claimed' || row.view === 'mine-released'
	);
	/** Nothing left for the viewer to do on it. */
	const closed = $derived(row.view === 'taken' || row.view === 'cancelled-on-me');
	/** A call is on. */
	const agreed = $derived(
		row.view === 'mine-claimed' || row.view === 'claimed-by-me' || row.view === 'joined'
	);
	const line = $derived(stateLine(row));
</script>

<article class="card slot" class:muted={closed}>
	<h3>
		<a id={whoId} {href}>
			<span>{mine ? 'You' : row.ownerName}</span>
			<span class="time">{formatTimeRange(row.startsAt, row.endsAt, tz)}</span>
		</a>
	</h3>
	{#if row.note}<p class="note">{row.note}</p>{/if}
	{#if line === null}
		<form method="POST" action="{href}?/claim">
			<button class="btn btn-primary" type="submit" aria-describedby={whoId}>Claim</button>
		</form>
	{:else}
		<p class:agreed class:muted={row.view === 'mine-open'}>{line}</p>
		{#if row.view === 'joinable'}
			<a class="btn btn-primary join" {href} aria-describedby={whoId}>Join</a>
		{/if}
	{/if}
</article>

<style>
	.slot {
		position: relative;
		/*
		 * A stacking context of its own, so the form's place above the stretched link is settled
		 * inside the card. Without it the form would also lie above anything on the page with no
		 * z-index, such as the bar at the bottom, and take the taps meant for it.
		 */
		isolation: isolate;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		/* A name or a note may be one long word, in the heading and in the state line alike. */
		overflow-wrap: anywhere;
	}

	/* A tap on the card shows at once, before the slot's page arrives. Not a press on Claim. */
	.slot:has(h3 a:active) {
		background: var(--color-accent-soft);
	}

	h3 {
		font-size: var(--text-lg);
		font-weight: 700;
	}

	h3 a {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		column-gap: var(--space-3);
		color: inherit;
		text-decoration: none;
		-webkit-tap-highlight-color: transparent;
	}

	/* The link covers the card, so a tap anywhere on it opens the slot. */
	h3 a::after {
		position: absolute;
		inset: 0;
		border-radius: var(--radius);
		content: '';
	}

	/* The focus ring goes around what the link covers. */
	h3 a:focus-visible {
		outline: none;
	}

	h3 a:focus-visible::after {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.time {
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}

	.note {
		font-style: italic;
	}

	/*
	 * Above the stretched link, and only as wide as its button, so the rest of the row opens the
	 * slot. Set a little apart from the name, the time and the note.
	 */
	form,
	.join {
		position: relative;
		z-index: 1;
		align-self: flex-start;
		margin-top: var(--space-2);
	}

	/* An ordinary button, no wider than its word needs; still a thumb tall. */
	.btn {
		padding-inline: var(--space-4);
	}

	.agreed {
		color: var(--color-accent);
		font-weight: 600;
	}
</style>
