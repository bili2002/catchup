<script lang="ts">
	import { onMount } from 'svelte';
	import { autoRefresh } from '#lib/auto-refresh.ts';
	import ClaimedByMe from './ClaimedByMe.svelte';
	import Closed from './Closed.svelte';
	import MineClaimed from './MineClaimed.svelte';
	import MineOpen from './MineOpen.svelte';
	import OpenSlot from './OpenSlot.svelte';
	import { headingFor } from './slot-page.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** How often the page asks again, so a claim, a release or a cancel shows up by itself. */
	const REFRESH_MS = 15_000;

	const slot = $derived(data.slot);
	const when = $derived(data.when);
	const heading = $derived(headingFor(slot, when, data.notice));

	const status = $derived(
		slot && data.notice === 'released'
			? `You gave it back. ${slot.ownerName} sees it's open again.`
			: ''
	);

	onMount(() => autoRefresh(REFRESH_MS));
</script>

<svelte:head>
	<title>{heading} · Catchup</title>
</svelte:head>

<section class="stack">
	<!-- Always in the page, so that screen readers announce its text when it changes. -->
	<p class="status" class:idle={!status} role="status">{status}</p>

	{#if !slot || !when}
		<!-- Ended, cancelled, not a friend's, never there: one screen, so none can be told apart. -->
		<Closed
			{heading}
			detail={data.notice === 'cancelled' ? "Your friends won't see it any more." : undefined}
		/>
	{:else if slot.view === 'open'}
		<OpenSlot {heading} note={slot.note} />
	{:else if slot.view === 'claimed-by-me'}
		<ClaimedByMe {heading} ownerName={slot.ownerName} note={slot.note} contact={slot.contact} />
	{:else if slot.view === 'mine-open'}
		<MineOpen {heading} note={slot.note} />
	{:else if slot.view === 'mine-released'}
		<MineOpen {heading} note={slot.note} releaserName={slot.releaserName} />
	{:else if slot.view === 'mine-claimed'}
		<MineClaimed {heading} claimerName={slot.claimerName} note={slot.note} contact={slot.contact} />
	{:else if slot.view === 'taken'}
		<!-- Whose it was and when. Who holds it is not said, and the slot rules do not send it. -->
		<Closed {heading} detail="{slot.ownerName} · {when.range} {when.day}" />
	{:else}
		<Closed {heading} detail="{when.range} {when.day}" />
	{/if}
</section>

<style>
	.status {
		padding: var(--space-3);
		border-radius: var(--radius);
		background: var(--color-accent-soft);
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.status.idle {
		position: absolute;
		padding: 0;
	}
</style>
