<!--
	@component
	The viewer's own slot while nobody holds it (`mine-open`, and `mine-released` when
	`releaserName` is given): the time, who can see it (`audience`, the owner's line for a slot
	that is not for all their friends: "Only Ana, Bob"), a button that shares it into a chat (only
	on a slot for all friends: `share` is absent otherwise), and a way to take it back.

	`share` is the link, the sentence that goes with it, and `primary` straight after posting,
	when sharing is the next thing to do. The link itself is not printed: the button is the one
	way to get it out, and it needs the page's scripts.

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
		audience?: string;
	};

	let { heading, note, releaserName, share, audience }: Props = $props();
</script>

<div class="card stack">
	<h1 class="page-title">{heading}</h1>
	<SlotNote {note} />
	{#if releaserName}<p>{releaserName} can't make it — open again</p>{/if}
	<p class="muted">{audience ?? 'Open to your friends'}</p>
	{#if share}
		<ShareButton text={share.text} url={share.url} primary={share.primary} />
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
