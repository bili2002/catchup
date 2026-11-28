<!--
	@component
	A call between two friends of the viewer that they may join (`joinable`): who is catching up
	and when, who else is coming, who will call, and the button. The form posts `?/join`, also
	before the page's scripts have loaded. With scripts, a tap that never reached the server (no
	signal) keeps the page and says so under the button.

	The line under the button is the one thing the app cannot keep to itself: it passes phone
	numbers only between friends, but a WhatsApp group call shows everyone's to everyone.

	Props:
	- `joining` — who else has joined, in a few words (`joiningLine`); `''` when nobody has.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import SlotNote from './SlotNote.svelte';

	type Props = { heading: string; ownerName: string; note: string | null; joining: string };

	let { heading, ownerName, note, joining }: Props = $props();

	let sending = $state(false);
	/** Why the last tap changed nothing, when the post never reached the join action. */
	let failure = $state('');
</script>

<div class="card stack">
	<h1 class="page-title">{heading}</h1>
	<SlotNote {note} />
	{#if joining}<p>{joining}</p>{/if}
	<p>{ownerName} will call you.</p>

	<form
		method="POST"
		action="?/join"
		use:enhance={enhanceInPlace({
			onfailure: (message) => (failure = message),
			onsending: (now) => (sending = now),
			unchanged: "you haven't joined yet"
		})}
	>
		<button class="btn btn-primary btn-block join" type="submit" disabled={sending}>Join</button>
	</form>
	<!-- Always in the page, so that screen readers announce its text when it changes. -->
	<p class="error-text failure" class:idle={!failure} role="status">{failure}</p>
	<p class="muted caveat">On WhatsApp, everyone on the call sees your number.</p>
</div>

<style>
	.join {
		min-height: 3.5rem;
		font-size: var(--text-lg);
	}

	.caveat {
		font-size: var(--text-sm);
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.failure.idle {
		position: absolute;
	}
</style>
