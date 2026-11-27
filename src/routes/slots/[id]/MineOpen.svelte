<!--
	@component
	The viewer's own slot while nobody holds it (`mine-open`, and `mine-released` when
	`releaserName` is given): the time, that friends can see it, a button that shares it into a
	chat, and a way to take it back.

	`share` is the link, the sentence that goes with it, and `primary` straight after posting,
	when sharing is the next thing to do. The link is also printed under the button, to copy by
	hand: the button needs the page's scripts, and a tap before they have loaded does nothing.
	The button, the link and the line about who can connect are one group, so that the line is
	read out as what the group is about.

	The cancel form says it was shown for an open slot (`expected`): if a friend has claimed it by
	the time the owner confirms, the `cancel` action does not cancel, because the warning here
	("Your friends will stop seeing it") no longer describes what cancelling would do.
-->
<script lang="ts">
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import ShareButton from '#lib/components/ShareButton.svelte';
	import SlotNote from './SlotNote.svelte';

	type Props = {
		heading: string;
		note: string | null;
		releaserName?: string;
		share?: { url: string; text: string; primary: boolean };
	};

	let { heading, note, releaserName, share }: Props = $props();
</script>

<div class="card stack">
	<h1 class="page-title">{heading}</h1>
	<SlotNote {note} />
	{#if releaserName}<p>{releaserName} can't make it — open again</p>{/if}
	<p class="muted">Open to your friends</p>
	{#if share}
		<div class="stack" role="group" aria-label="Share this slot" aria-describedby="share-note">
			<ShareButton text={share.text} url={share.url} primary={share.primary} />
			<p class="muted link">{share.url}</p>
			<p class="muted" id="share-note">Anyone who opens this link can connect with you.</p>
		</div>
	{/if}
</div>

<ConfirmDetails
	label="Cancel"
	action="?/cancel"
	confirmLabel="Yes, cancel it"
	cancelLabel="Keep it"
	fields={{ expected: 'open' }}
	button
>
	Cancel this one? Your friends will stop seeing it.
</ConfirmDetails>

<style>
	.link {
		font-size: var(--text-sm);
	}
</style>
