<!--
	@component
	An action that needs a second, deliberate tap: an opener, and behind it a warning with the
	button that posts a form action and a way to back out.

	It is a `<details>`, so it opens and posts before the page's scripts have loaded and without
	them, and one opened before they start stays open when they do. With scripts, the post goes
	through `enhance`: the page's data is refreshed in place and the warning closes again when the
	action succeeded. The button is off while a post is under way, and a post that never reached
	the server (no signal) leaves the page as it is and says so under the buttons. With scripts it
	is also scrolled into view when it opens: at the end of a long page its buttons would
	otherwise open under the bar at the bottom of the screen.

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

	// Whether the warning is open is the element's own: nothing here is bound to it. A bound value
	// is written over the element when the page's scripts start, which shut a warning opened
	// before they had. The two things that close it tell the element (see `close`).
	let details: HTMLDetailsElement | null = null;
	let sending = $state(false);
	/** Why the last tap on the confirm button changed nothing. */
	let failure = $state('');

	/**
	 * Brings the opened warning and its buttons into view, by as little as it takes (nothing when
	 * they are in view already). Glides there unless the person asked for less motion.
	 */
	function reveal(): void {
		// Closing is a toggle too.
		if (!details?.open) return;
		const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
		details.scrollIntoView({ block: 'nearest', behavior: still ? 'instant' : 'smooth' });
	}

	/** Shuts the warning, if it is still in the page: a post that removed its own row took it away. */
	function close(): void {
		if (details) details.open = false;
	}
</script>

<details bind:this={details} ontoggle={reveal}>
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
					close();
					ondone?.();
				}
			})}
		>
			{#each Object.entries(fields) as [name, value] (name)}
				<input type="hidden" {name} {value} />
			{/each}
			<button class="btn btn-{tone}" type="submit" disabled={sending}>{confirmLabel}</button>
			<button class="btn btn-quiet" type="button" onclick={close}>
				{cancelLabel}
			</button>
		</form>
		<!-- Always in the page, so that screen readers announce its text when it changes. -->
		<p class="error-text failure" class:idle={!failure} role="status">{failure}</p>
	</div>
</details>

<style>
	/*
	 * How far above the bottom of the screen `reveal` stops: clear of the bar there and of the
	 * "I'm free" button floating over it. Their sizes are the layout's (`.app-nav a`,
	 * `.free-button` in `src/routes/+layout.svelte`): 3.5rem, and 3.25rem with a gap above the bar.
	 */
	details {
		scroll-margin-bottom: calc(
			3.5rem + 3.25rem + var(--space-4) + var(--space-2) + env(safe-area-inset-bottom)
		);
	}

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
