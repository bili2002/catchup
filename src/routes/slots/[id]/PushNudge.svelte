<!--
	@component
	One quiet line under a slot for the people who will be told when it changes (its owner, the
	friend who claimed it and the friends who joined): "Want to hear about this straight away? Turn
	on notifications", leading to the notifications screen.

	It appears only once the page's scripts have looked, and only where it is of use: this device
	could have notifications and has none, and the person has not said no (to the browser's
	question, or by turning them off on this device themselves). An iPhone in a browser tab counts
	(the screen it leads to says to install first). It never asks the browser for permission
	itself: only the button on the notifications screen does.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { couldTurnOn, thisBrowser } from '#lib/push/client.ts';

	/** `userId` is the signed-in viewer's id: a turn-off is remembered per person. */
	type Props = { userId: string };

	let { userId }: Props = $props();

	let offered = $state(false);

	onMount(() => {
		void couldTurnOn(thisBrowser(), userId).then((could) => (offered = could));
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

	/* A thumb-sized target, whatever the text size: the link is as tall as anything tappable. */
	a {
		display: inline-flex;
		align-items: center;
		min-height: var(--tap);
		font-weight: 600;
	}
</style>
