<!--
	@component
	A friend's slot the viewer can take (`open`): who is free and when, and the one button this app
	is for. The form posts `?/claim`, also before the page's scripts have loaded. With scripts, a
	tap that never reached the server (no signal) keeps the page and says so under the button.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';

	type Props = { heading: string; note: string | null };

	let { heading, note }: Props = $props();

	let sending = $state(false);
	/** Why the last tap changed nothing, when the post never reached the claim action. */
	let failure = $state('');
</script>

<div class="card stack">
	<h1 class="page-title">{heading}</h1>
	{#if note}<p class="note">“{note}”</p>{/if}

	<form
		method="POST"
		action="?/claim"
		use:enhance={enhanceInPlace({
			onfailure: (message) => (failure = message),
			onsending: (now) => (sending = now),
			unchanged: "the call isn't yours yet"
		})}
	>
		<button class="btn btn-primary btn-block claim" type="submit" disabled={sending}>
			Claim this call
		</button>
	</form>
	<!-- Always in the page, so that screen readers announce its text when it changes. -->
	<p class="error-text failure" class:idle={!failure} role="status">{failure}</p>
</div>

<style>
	.note {
		overflow-wrap: anywhere;
	}

	.claim {
		min-height: 3.5rem;
		font-size: var(--text-lg);
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.failure.idle {
		position: absolute;
	}
</style>
