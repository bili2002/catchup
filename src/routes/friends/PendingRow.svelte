<!--
	@component
	One friend request in a list on the Friends page: who it is about, then its buttons (Accept and
	Decline, or Cancel). Each button posts its own form action with `fields`, also without scripts;
	the action answers with a redirect to this page, where the row is gone. With scripts the post
	is made in place, and one that never reached the server says why under the row.

	Props:
	- `fields` — hidden form fields every button posts, as `{ name: value }`.
	- `buttons` — `{ action, label, spoken, primary? }`: the action (`?/accept`), the button's
	  text, and what a screen reader hears after it (the person's name), since every row has the
	  same buttons.
	- `ondone` — called with the address the action sent the page to, after a post made with
	  scripts and the page reloaded.
	- `children` — who the request is about.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import SubmitButton from '#lib/components/SubmitButton.svelte';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';

	type Button = { action: string; label: string; spoken: string; primary?: boolean };
	type Props = {
		fields: Record<string, string>;
		buttons: Button[];
		ondone: (location: string) => void;
		children: Snippet;
	};

	let { fields, buttons, ondone, children }: Props = $props();

	/** Which button's post is on its way. */
	let sending = $state<Record<string, boolean>>({});
	/** Why the last tap changed nothing. */
	let failure = $state('');
</script>

<li class="pending">
	<span class="who">{@render children()}</span>
	<span class="buttons">
		{#each buttons as button (button.action)}
			<form
				method="POST"
				action={button.action}
				use:enhance={enhanceInPlace({
					onfailure: (message) => (failure = message),
					onsending: (now) => (sending[button.action] = now),
					ondone: (result) => {
						if (result.type === 'redirect') ondone(result.location);
					}
				})}
			>
				{#each Object.entries(fields) as [name, value] (name)}
					<input type="hidden" {name} {value} />
				{/each}
				<SubmitButton sending={sending[button.action] ?? false} primary={button.primary}>
					{button.label}<span class="spoken"> {button.spoken}</span>
				</SubmitButton>
			</form>
		{/each}
	</span>
	<!-- Always in the page, so that screen readers announce its text when it changes. -->
	<p class="error-text failure" class:idle={!failure} role="status">{failure}</p>
</li>

<style>
	.pending {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2) var(--space-3);
	}

	.who {
		min-width: 0;
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.buttons {
		display: flex;
		gap: var(--space-2);
		margin-left: auto;
	}

	/* Heard, not seen: which person the button is about. */
	.spoken {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	.failure {
		flex-basis: 100%;
	}

	/* An empty status line stays in the page for screen readers but out of the row's spacing. */
	.failure.idle {
		position: absolute;
	}
</style>
