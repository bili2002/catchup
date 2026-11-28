<!--
	@component
	The username field, the same wherever one is typed or shown: no capital first letter, no
	autocorrect, and `autocomplete="username"`, which is what lets a phone save the username and
	password as a pair and offer them again.

	The field keeps its own text. `value` is what it holds when it is first drawn, and nothing the
	page does afterwards writes into it: an attribute that follows the page's data is written
	again whenever anything beside it changes, over what the person has typed since.

	Props:
	- `value` — what the field holds at first: what was typed and refused (a page drawn without
	  scripts), or the person's username.
	- `readonly` — the username cannot be changed here: it is shown so that the phone saves the
	  right pair with the password typed beside it. Default false.
	- `example` — show an example (`maria.p`) while the field is empty, where a username is being
	  chosen. Default false.
	- `error` — why it was refused, or `''`.
	- `more` — optional snippet after the reason, on the same line (a link to sign in).
	- `field` — bindable: the input, for moving focus to it.

	The form field is `username`; the input's id is `username` and the reason's `username-error`.

	```svelte
	<UsernameField value={form?.username ?? ''} example error={errors.username} />
	<UsernameField value={data.username} readonly />
	```
-->
<script lang="ts">
	import { untrack, type Snippet } from 'svelte';

	type Props = {
		value: string;
		readonly?: boolean;
		example?: boolean;
		error?: string;
		more?: Snippet;
		field?: HTMLInputElement;
	};

	let {
		value,
		readonly = false,
		example = false,
		error = '',
		more,
		field = $bindable()
	}: Props = $props();

	let typed = $state(untrack(() => value));
</script>

<div class="field">
	<label for="username">Username</label>
	<!-- No maxlength: browsers count an emoji as two, the server counts what a person sees. -->
	<input
		bind:this={field}
		id="username"
		name="username"
		required
		{readonly}
		autocomplete="username"
		autocapitalize="none"
		autocorrect="off"
		spellcheck="false"
		placeholder={example ? 'maria.p' : undefined}
		bind:value={typed}
		aria-invalid={error ? 'true' : undefined}
		aria-describedby={error ? 'username-error' : undefined}
	/>
	{#if error}
		<p class="error-text" id="username-error">
			{error}{#if more}{@render more()}{/if}
		</p>
	{/if}
</div>

<style>
	input::placeholder {
		opacity: 0.45;
	}

	input[readonly] {
		border-color: transparent;
		background: transparent;
		padding-inline: 0;
	}
</style>
