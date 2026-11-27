<!--
	@component
	What the owner wrote on the slot, in italics. Nothing when they wrote nothing.
-->
<script lang="ts">
	type Props = { note: string | null };

	let { note }: Props = $props();
</script>

{#if note}<p>{note}</p>{/if}

<style>
	p {
		font-style: italic;
	}
</style>
