<!--
	@component
	The viewer's own slot while nobody holds it (`mine-open`, and `mine-released` when
	`releaserName` is given): the time, that friends can see it, and a way to take it back.
-->
<script lang="ts">
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';

	type Props = { heading: string; note: string | null; releaserName?: string };

	let { heading, note, releaserName }: Props = $props();
</script>

<div class="card stack">
	<h1 class="page-title">{heading}</h1>
	{#if note}<p class="note">“{note}”</p>{/if}
	{#if releaserName}<p>{releaserName} can't make it — open again</p>{/if}
	<p class="muted">Open to your friends</p>
</div>

<ConfirmDetails
	label="Cancel"
	action="?/cancel"
	confirmLabel="Yes, cancel it"
	cancelLabel="Keep it"
	button
>
	Cancel this one? Your friends will stop seeing it.
</ConfirmDetails>

<style>
	.note {
		overflow-wrap: anywhere;
	}
</style>
