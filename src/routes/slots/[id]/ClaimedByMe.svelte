<!--
	@component
	A friend's slot the viewer holds (`claimed-by-me`). Between the two of them the call is the
	viewer's to start, and the way to start it is the biggest thing on the page. Once anyone has
	joined (`others`), the owner starts it instead, and the page lists everyone on the call.
	Either way there is the way to let mutual friends join, and "Can't make it" gives the slot
	back after a confirm.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import type { Contact, PersonOnCall } from '#lib/server/slots/index.ts';
	import ContactLinks from './ContactLinks.svelte';
	import OpenToMutuals from './OpenToMutuals.svelte';
	import People from './People.svelte';
	import SlotNote from './SlotNote.svelte';
	import Tick from './Tick.svelte';

	type Props = {
		heading: string;
		ownerName: string;
		note: string | null;
		contact: Contact;
		opened: boolean;
		others: PersonOnCall[];
		/** The call's chat, placed under the card. */
		chat?: Snippet;
	};

	let { heading, ownerName, note, contact, opened, others, chat }: Props = $props();

	/** Somebody joined: more than the two of them are on the call. */
	const group = $derived(others.length > 0);
</script>

<div class="card stack settled">
	<Tick />
	<h1 class="page-title">{heading}</h1>
	<SlotNote {note} />
	{#if group}
		<People people={[{ name: ownerName, contact }, ...others]} />
	{:else}
		<ContactLinks name={ownerName} {contact} primary />
	{/if}
	<OpenToMutuals {opened} canClose={!group} otherName={ownerName} />
</div>

{@render chat?.()}

<ConfirmDetails
	label="Can't make it"
	action="?/release"
	confirmLabel="Yes, give it back"
	cancelLabel="Keep it"
	button
>
	{#if group}
		Give it back? The others carry on without you.
	{:else}
		Give this call back? It opens again for {ownerName}'s other friends, and {ownerName} sees that you
		can't make it.
	{/if}
</ConfirmDetails>
