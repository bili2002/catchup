<!--
	@component
	The viewer's own slot once a friend holds it (`mine-claimed`): who will call and when, how to
	reach them in case the owner wants to start, and a way to cancel after a confirm.
-->
<script lang="ts">
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import ContactLinks from './ContactLinks.svelte';

	type Props = {
		heading: string;
		claimerName: string;
		note: string | null;
		contact: { phone: string | null; reachNote: string | null };
	};

	let { heading, claimerName, note, contact }: Props = $props();
</script>

<div class="card stack settled">
	<h1 class="page-title">{heading}</h1>
	{#if note}<p class="note">“{note}”</p>{/if}
	<ContactLinks name={claimerName} {contact} />
</div>

<ConfirmDetails
	label="Cancel"
	action="?/cancel"
	confirmLabel="Yes, cancel it"
	cancelLabel="Keep it"
	button
>
	Cancel this one? {claimerName} will see that you had to cancel.
</ConfirmDetails>

<style>
	.settled {
		border-color: var(--color-accent);
		background: var(--color-accent-soft);
	}

	.note {
		overflow-wrap: anywhere;
	}
</style>
