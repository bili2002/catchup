<!--
	@component
	For a signed-in person who opened a link shared by someone they are not yet connected with:
	who shared it, and one button that connects the two and then shows what was shared. Nothing of
	the slot is here, and nothing of it was sent to this page.

	The form posts `?/connect` with the `via` from the page's address (the sharer's invite token,
	which this viewer was handed with the link), also before the page's scripts have loaded.

	Props:
	- `heading` — the page's headline: "«Name» shared this with you".
	- `sharerName` — the name of the person who shared the link.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';

	type Props = { heading: string; sharerName: string };

	let { heading, sharerName }: Props = $props();

	let sending = $state(false);
	/** Why the last tap changed nothing, when the post never reached the connect action. */
	let failure = $state('');
</script>

<div class="card stack">
	<h1 class="page-title">{heading}</h1>
	<p>
		Connect with {sharerName} to see it. Once you're connected, you see each other's free slots.
	</p>

	<form
		method="POST"
		action="?/connect"
		use:enhance={enhanceInPlace({
			onfailure: (message) => (failure = message),
			onsending: (now) => (sending = now),
			unchanged: "you're not connected yet"
		})}
	>
		<input type="hidden" name="via" value={page.url.searchParams.get('via') ?? ''} />
		<button class="btn btn-primary btn-block connect" type="submit" disabled={sending}>
			Connect and view
		</button>
	</form>
	<!-- Always in the page, so that screen readers announce its text when it changes. -->
	<p class="error-text failure" class:idle={!failure} role="status">{failure}</p>
</div>

<style>
	.connect {
		min-height: 3.5rem;
		font-size: var(--text-lg);
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.failure.idle {
		position: absolute;
	}
</style>
