<!--
	@component
	For the two people of a claimed call: the way to let the friends they both have join it, and,
	once it is open to them, a line saying so with the way to close it again while nobody has
	joined. Who joined is listed by the view around this, and nothing is said while nobody has.

	Opening is a change to who can see the call, so it sits behind a confirm that says who will
	see it and that the other of the two is told. Closing takes it back and needs none. Both post
	form actions (`?/open`, `?/close`), also before the page's scripts have loaded.

	Props:
	- `opened` — the call is open to mutual friends.
	- `canClose` — nobody has joined yet.
	- `otherName` — the other of the two.
	- `expected` — the owner's page passes the claimer's name here, and the form posts it: the
	  `open` action opens nothing if someone else holds the slot by then (see there).
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import { OPENED_LINE } from './slot-page.ts';

	type Props = { opened: boolean; canClose: boolean; otherName: string; expected?: string };

	let { opened, canClose, otherName, expected }: Props = $props();

	let sending = $state(false);
	/** Why the last tap changed nothing, when the post never reached the close action. */
	let failure = $state('');
</script>

{#if opened}
	<div class="opened">
		<p class="muted">{OPENED_LINE}</p>
		{#if canClose}
			<form
				method="POST"
				action="?/close"
				use:enhance={enhanceInPlace({
					onfailure: (message) => (failure = message),
					onsending: (now) => (sending = now),
					unchanged: "it's still open"
				})}
			>
				<button class="btn btn-quiet" type="submit" disabled={sending}>Close it again</button>
			</form>
		{/if}
	</div>
	<!-- Always in the page, so that screen readers announce its text when it changes. -->
	<p class="error-text failure" class:idle={!failure} role="status">{failure}</p>
{:else}
	<!--
		Keyed by the name: a warning that comes to name someone else (the slot changed hands while
		it was open) starts closed again, to be opened and read.
	-->
	{#key otherName}
		<ConfirmDetails
			label="Let mutual friends join"
			action="?/open"
			confirmLabel="Yes, open it"
			cancelLabel="Not now"
			fields={expected === undefined ? {} : { expected }}
			tone="primary"
			button
		>
			Friends you and {otherName} both have will see this and can join. {otherName} is told.
		</ConfirmDetails>
	{/key}
{/if}

<style>
	.opened {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		column-gap: var(--space-3);
		min-height: var(--tap);
	}

	/* In line with the text beside it, not set in from the card's edge. */
	.btn {
		padding-inline: 0;
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.failure.idle {
		position: absolute;
	}
</style>
