<!--
	@component
	One quiet line under a slot for the two people who will be told when it changes (its owner and
	the friend who claimed it): "Want to hear about this straight away? Turn on notifications",
	leading to the notifications screen.

	It appears only once the page's scripts have looked, and only where it is of use: this device
	could have notifications and has none, and the person has not refused them. An iPhone in a
	browser tab counts (the screen it leads to says to install first). It never asks the browser
	for permission itself: only the button on the notifications screen does.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { couldTurnOn, thisBrowser } from '#lib/push/client.ts';

	let offered = $state(false);

	onMount(() => {
		void couldTurnOn(thisBrowser()).then((could) => (offered = could));
	});
</script>

{#if offered}
	<p class="muted nudge">
		Want to hear about this straight away?
		<a href={resolve('/settings/notifications')}>Turn on notifications</a>
	</p>
{/if}

<style>
	.nudge {
		font-size: var(--text-sm);
	}

	/* A thumb-sized target without making the line tall: the link's box grows, the text stays. */
	a {
		display: inline-block;
		padding-block: var(--space-3);
		font-weight: 600;
	}
</style>
