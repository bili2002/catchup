<!--
	@component
	An action that needs a second, deliberate tap: an opener, and behind it a warning with the
	button that posts a form action and a way to back out.

	It is a `<details>`, so it opens and posts before the page's scripts have loaded and without
	them. With scripts, the post goes through `enhance`: the page's data is refreshed in place and
	the warning closes again when the action succeeded. The button is off while a post is under
	way, and a post that never reached the server (no signal) leaves the page as it is and says so
	under the buttons.

	Props:
	- `label` — the opener's text, e.g. "Remove".
	- `action` — the form action to post to, e.g. `?/remove`.
	- `confirmLabel` — the text of the button that does it, e.g. "Remove Bob". Make it different
	  from `label`, so the two taps cannot be confused.
	- `cancelLabel` — the text of the button that closes the warning. Default "Cancel"; pass
	  something else where the action itself is a cancellation ("Keep it").
	- `fields` — hidden form fields to post, as `{ name: value }`. Default none.
	- `button` — draw the opener as a button rather than as accent-coloured text. Default false.
	- `tone` — how the button that does it is drawn: `danger` (the default) for something taken
	  away or called off, `primary` for a step forward that still wants a second tap.
	- `lead` — optional snippet shown at the start of the opener's row, e.g. the name of the
	  person the action is about. The opener's text then sits at the end of the row.
	- `children` — the warning: what will happen, in a sentence or two.
	- `ondone` — optional; called after a post made with scripts succeeded and the page's data
	  has been refreshed. For moving focus or announcing the outcome.

	```svelte
	<ConfirmDetails label="Remove" action="?/remove" confirmLabel="Remove Bob" fields={{ friendId }}>
		Remove Bob? You'll stop seeing each other's free slots.
	</ConfirmDetails>
	```
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';

	type Props = {
		label: string;
		action: string;
		confirmLabel: string;
		cancelLabel?: string;
		fields?: Record<string, string>;
		button?: boolean;
		tone?: 'danger' | 'primary';
		lead?: Snippet;
		children: Snippet;
		ondone?: () => void;
	};

	let {
		label,
		action,
		confirmLabel,
		cancelLabel = 'Cancel',
		fields = {},
		button = false,
		tone = 'danger',
		lead,
		children,
		ondone
	}: Props = $props();

	let open = $state(false);
	let sending = $state(false);
	/** Why the last tap on the confirm button changed nothing. */
	let failure = $state('');
</script>

<details bind:open>
	<summary>
		{#if lead}<span class="lead">{@render lead()}</span>{/if}
		<span class={button ? 'btn' : 'opener'}>{label}</span>
	</summary>
	<div class="confirm">
		<p>{@render children()}</p>
		<form
			method="POST"
			{action}
			use:enhance={enhanceInPlace({
				onfailure: (message) => (failure = message),
				onsending: (now) => (sending = now),
				ondone: (result) => {
					if (result.type !== 'success') return;
					open = false;
					ondone?.();
				}
			})}
		>
			{#each Object.entries(fields) as [name, value] (name)}
				<input type="hidden" {name} {value} />
			{/each}
			<button class="btn btn-{tone}" type="submit" disabled={sending}>{confirmLabel}</button>
			<button class="btn btn-quiet" type="button" onclick={() => (open = false)}>
				{cancelLabel}
			</button>
		</form>
		<!-- Always in the page, so that screen readers announce its text when it changes. -->
		<p class="error-text failure" class:idle={!failure} role="status">{failure}</p>
	</div>
</details>

<style>
	summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		min-height: var(--tap);
		cursor: pointer;
		list-style: none;
		-webkit-tap-highlight-color: transparent;
	}

	summary::-webkit-details-marker {
		display: none;
	}

	.lead {
		min-width: 0;
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.opener {
		color: var(--color-accent);
		font-weight: 600;
	}

	.confirm {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding-block: var(--space-2);
	}

	form {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.failure.idle {
		position: absolute;
	}
</style>
