<!--
	@component
	The viewer's own slot once a friend holds it (`mine-claimed`): who will call and when, how to
	reach them, the way to let mutual friends join, and a way to cancel after a confirm. The cancel
	form says it was shown for a claimed slot (`expected`), see the `cancel` action.

	`audience` is the owner's line for a slot that is not for all their friends ("Not Mira").

	Once anyone has joined (`others`), the owner is the one who starts the call: the page says how,
	the claimer's number becomes the biggest thing on it, and the joiners are listed under it.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import type { PersonOnCall } from '#lib/server/slots/index.ts';
	import ContactLinks from './ContactLinks.svelte';
	import OpenToMutuals from './OpenToMutuals.svelte';
	import People from './People.svelte';
	import SlotNote from './SlotNote.svelte';

	type Props = {
		heading: string;
		claimerName: string;
		note: string | null;
		contact: { phone: string | null };
		opened: boolean;
		others: PersonOnCall[];
		/** The call's chat, placed under the card. */
		chat?: Snippet;
		audience?: string;
	};

	let { heading, claimerName, note, contact, opened, others, chat, audience }: Props = $props();

	/** Somebody joined: more than the two of them are on the call. */
	const group = $derived(others.length > 0);
</script>

<div class="card stack settled">
	<h1 class="page-title">{heading}</h1>
	<SlotNote {note} />
	{#if audience}<p class="muted">{audience}</p>{/if}
	{#if group}<p>Call {claimerName}, then add the others.</p>{/if}
	<ContactLinks name={claimerName} {contact} primary={group} />
	<People people={others} />
	<OpenToMutuals {opened} canClose={!group} otherName={claimerName} expected={claimerName} />
</div>

{@render chat?.()}

<ConfirmDetails
	label="Cancel"
	action="?/cancel"
	confirmLabel="Yes, cancel it"
	cancelLabel="Keep it"
	fields={{ expected: 'claimed' }}
	button
>
	{#if group}
		Cancel it for everyone on the call?
	{:else}
		Cancel this one? {claimerName} will see that you had to cancel.
	{/if}
</ConfirmDetails>
