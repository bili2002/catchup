<script lang="ts">
	import { untrack } from 'svelte';
	import { afterNavigate, onNavigate } from '$app/navigation';
	import { autoRefresh } from '#lib/auto-refresh.ts';
	import Chat from './Chat.svelte';
	import ClaimedByMe from './ClaimedByMe.svelte';
	import Closed from './Closed.svelte';
	import Joinable from './Joinable.svelte';
	import Joined from './Joined.svelte';
	import MineClaimed from './MineClaimed.svelte';
	import MineOpen from './MineOpen.svelte';
	import OpenSlot from './OpenSlot.svelte';
	import PushNudge from './PushNudge.svelte';
	import SharedWithYou from './SharedWithYou.svelte';
	import {
		CLOSED_LINE,
		detailFor,
		headingFor,
		joiningLine,
		OPENED_LINE,
		sharedHeading,
		statusFor
	} from './slot-page.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	/** How often the page asks again, so a claim, a join, a release or a cancel shows up by itself. */
	const REFRESH_MS = 15_000;
	/** And how often while the viewer has the call's chat: a message should not wait that long. */
	const CHAT_REFRESH_MS = 5_000;

	const slot = $derived(data.slot);
	const when = $derived(data.when);
	const heading = $derived(
		data.sharedBy ? sharedHeading(data.sharedBy) : headingFor(slot, when, data.notice)
	);
	const acknowledgement = $derived(statusFor(slot, data.notice));

	/** Whether the call is open to mutual friends; `null` on a view that is not told. */
	const opened = $derived(slot && 'opened' in slot ? slot.opened : null);

	// When the slot changes under the viewer (a refresh brought "Bob will call you", "Ana had to
	// cancel this one", or, once a friend joined, "You start the call"), only the heading changes,
	// and a screen reader says nothing. The new heading is then put in the status region as well.
	// After a navigation (the viewer's own action, or opening the page) SvelteKit announces the
	// page's title, which is the heading, so nothing is added then.
	//
	// With one exception: opening a call to mutual friends, and closing it again, leave the
	// heading as it was, so after the viewer's own tap the title says nothing new. What changed
	// is then put in the status region: the line now on screen, or that it is closed.
	let arrived = $state('');
	let navigating = false;
	let seenHeading = untrack(() => heading);
	let seenSlot = untrack(() => slot?.id);
	let seenOpened = untrack(() => opened);

	// What is typed in the chat's field and not sent yet. It is kept here, not in the chat itself:
	// when the viewer's place on the call changes (a friend who joined is given the claimer's
	// place), the view and the chat inside it are made anew, and the half-typed line must stay.
	// It starts as the text of a message the server refused, for a page posted without scripts.
	let draft = $state(untrack(() => form?.say?.body ?? ''));
	// Nor outlives the chat it was typed for: the call was given back or cancelled, and a line meant
	// for Bob must not wait in the field for whoever claims next.
	$effect(() => {
		if (!data.chat) draft = '';
	});

	onNavigate(() => {
		navigating = true;
	});
	afterNavigate(() => {
		navigating = false;
		seenHeading = heading;
		// A line typed for one call is not carried to another.
		if (slot?.id !== seenSlot) draft = '';
		const flipped =
			slot?.id === seenSlot && opened !== null && seenOpened !== null && opened !== seenOpened;
		arrived = flipped ? (opened ? OPENED_LINE : CLOSED_LINE) : '';
		seenSlot = slot?.id;
		seenOpened = opened;
	});
	$effect(() => {
		const said = heading;
		const open = opened;
		untrack(() => {
			// Under way to another page or back from an action: `afterNavigate` has the last word.
			if (navigating) return;
			// The other of the two opening or closing the call is noted, not announced.
			seenOpened = open;
			if (said === seenHeading) return;
			seenHeading = said;
			arrived = said;
		});
	});

	// One refresh, restarted when the page gains or loses a chat: an owner's page becomes a chat
	// page through a refresh, without being opened again. The one before is stopped first.
	const refreshMs = $derived(data.chat ? CHAT_REFRESH_MS : REFRESH_MS);
	$effect(() => autoRefresh(refreshMs));
</script>

<svelte:head>
	<title>{heading} · Catchup</title>
</svelte:head>

<!--
	The chat of a call, for the views of the people on it, which place it under their card. Only
	they are sent a `chat` at all.
-->
{#snippet chat()}
	{#if data.chat}
		<Chat items={data.chat.items} tz={data.tz} bind:draft refusal={form?.say?.message ?? ''} />
	{/if}
{/snippet}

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
			<ClaimedByMe
				{heading}
				ownerName={slot.ownerName}
				note={slot.note}
				contact={slot.contact}
				opened={slot.opened}
				others={slot.others}
				{chat}
			/>
		{:else if slot.view === 'mine-open'}
			<MineOpen {heading} note={slot.note} share={data.share} audience={data.audience} />
		{:else if slot.view === 'mine-released'}
			<MineOpen
				{heading}
				note={slot.note}
				releaserName={slot.releaserName}
				share={data.share}
				audience={data.audience}
			/>
		{:else if slot.view === 'mine-claimed'}
			<MineClaimed
				{heading}
				claimerName={slot.claimerName}
				note={slot.note}
				contact={slot.contact}
				opened={slot.opened}
				others={slot.others}
				{chat}
				audience={data.audience}
			/>
		{:else if slot.view === 'joinable'}
			<Joinable
				{heading}
				ownerName={slot.ownerName}
				note={slot.note}
				joining={joiningLine(slot.others, slot.moreCount)}
			/>
		{:else if slot.view === 'joined'}
			<!-- The owner first, then the friend who claimed, then the others who joined. -->
			<Joined
				{heading}
				note={slot.note}
				people={[
					{ name: slot.ownerName, contact: slot.contact },
					{ name: slot.claimerName, contact: slot.claimerContact },
					...slot.others
				]}
				{chat}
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
