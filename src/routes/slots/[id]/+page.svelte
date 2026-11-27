<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { afterNavigate, onNavigate } from '$app/navigation';
	import { autoRefresh } from '#lib/auto-refresh.ts';
	import ClaimedByMe from './ClaimedByMe.svelte';
	import Closed from './Closed.svelte';
	import MineClaimed from './MineClaimed.svelte';
	import MineOpen from './MineOpen.svelte';
	import OpenSlot from './OpenSlot.svelte';
	import PushNudge from './PushNudge.svelte';
	import SharedWithYou from './SharedWithYou.svelte';
	import { detailFor, headingFor, sharedHeading, statusFor } from './slot-page.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** How often the page asks again, so a claim, a release or a cancel shows up by itself. */
	const REFRESH_MS = 15_000;

	const slot = $derived(data.slot);
	const when = $derived(data.when);
	const heading = $derived(
		data.sharedBy ? sharedHeading(data.sharedBy) : headingFor(slot, when, data.notice)
	);
	const acknowledgement = $derived(statusFor(slot, data.notice));

	// When the slot changes under the viewer (a refresh brought "Bob will call you", or "Ana had
	// to cancel this one"), only the heading changes, and a screen reader says nothing. The new
	// heading is then put in the status region as well. After a navigation (the viewer's own
	// action, or opening the page) SvelteKit announces the page's title, which is the heading, so
	// nothing is added then.
	let arrived = $state('');
	let navigating = false;
	let seenView = untrack(() => data.slot?.view ?? null);

	onNavigate(() => {
		navigating = true;
	});
	afterNavigate(() => {
		navigating = false;
		seenView = slot?.view ?? null;
		arrived = '';
	});
	$effect(() => {
		const view = slot?.view ?? null;
		const said = heading;
		untrack(() => {
			if (view === seenView) return;
			seenView = view;
			if (!navigating) arrived = said;
		});
	});

	onMount(() => autoRefresh(REFRESH_MS));
</script>

<svelte:head>
	<title>{heading} · Catchup</title>
</svelte:head>

<section class="stack slot-page">
	<!--
		Always in the page, so that screen readers announce its text when it changes. An
		acknowledgement is shown; a heading repeated for screen readers (`heard-only`) is not.
	-->
	<p
		class="status"
		class:idle={!arrived && !acknowledgement}
		class:heard-only={!!arrived}
		role="status"
	>
		{arrived || acknowledgement}
	</p>

	<!-- Keyed, so nothing a view remembers (an open confirm, a failure) moves on to another slot. -->
	{#key slot?.id}
		{#if data.sharedBy}
			<!-- A shared link, opened by someone its sharer is not connected with yet. No slot here. -->
			<SharedWithYou {heading} sharerName={data.sharedBy} />
		{:else if !slot || !when}
			<!-- Ended, cancelled, not a friend's, never there: one screen, so none can be told apart. -->
			<Closed {heading} detail={detailFor(slot, when, data.notice)} />
		{:else if slot.view === 'open'}
			<OpenSlot {heading} note={slot.note} />
		{:else if slot.view === 'claimed-by-me'}
			<ClaimedByMe {heading} ownerName={slot.ownerName} note={slot.note} contact={slot.contact} />
		{:else if slot.view === 'mine-open'}
			<MineOpen {heading} note={slot.note} share={data.share} />
		{:else if slot.view === 'mine-released'}
			<MineOpen {heading} note={slot.note} releaserName={slot.releaserName} share={data.share} />
		{:else if slot.view === 'mine-claimed'}
			<MineClaimed
				{heading}
				claimerName={slot.claimerName}
				note={slot.note}
				contact={slot.contact}
			/>
		{:else}
			<!-- Taken, or cancelled on the viewer. Who holds a taken slot is not sent here at all. -->
			<Closed {heading} detail={detailFor(slot, when, data.notice)} />
		{/if}
		{#if data.pushReady && data.user}<PushNudge userId={data.user.id} />{/if}
	{/key}
</section>

<style>
	/* A name or a note may be 40 or 80 characters with no space in it: break it, never scroll. */
	.slot-page {
		overflow-wrap: anywhere;
	}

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

	/* In the page for screen readers only: the same words are on screen as the heading. */
	.status.heard-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	/* The card of a call that is settled, for the claimer and for the owner alike. */
	.slot-page :global(.settled) {
		border-color: var(--color-accent);
		background: var(--color-accent-soft);
	}
</style>
