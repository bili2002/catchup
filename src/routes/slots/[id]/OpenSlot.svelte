<!--
	@component
	A friend's slot the viewer can take (`open`): who is free and when, and the one button this app
	is for. The form posts `?/claim`, also before the page's scripts have loaded.
-->
<script lang="ts">
	import { enhance } from '$app/forms';

	type Props = { heading: string; note: string | null };

	let { heading, note }: Props = $props();

	let sending = $state(false);
	/** Why the last tap changed nothing, when the request never got an answer. */
	let failure = $state('');
</script>

<div class="card stack">
	<h1 class="page-title">{heading}</h1>
	{#if note}<p class="note">“{note}”</p>{/if}

	<form
		method="POST"
		action="?/claim"
		use:enhance={() => {
			sending = true;
			failure = '';
			return async ({ result, update }) => {
				// No status: the request got no answer at all, so nothing was claimed. Say so here,
				// with the button still in reach, instead of replacing the page with an error.
				if (result.type === 'error' && result.status === undefined) {
					const cause = navigator.onLine ? "Catchup didn't answer" : "You're offline";
					failure = `${cause}, so the call isn't yours yet. Tap again in a moment.`;
				} else {
					await update();
				}
				sending = false;
			};
		}}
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
