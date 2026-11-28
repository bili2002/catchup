<!--
	@component
	A password field with its label, a Show / Hide control and, when refused, the reason under it.

	The input never has a `value`: a password that was posted is not written back into a page, so
	after a refused post without scripts the field comes back empty. With scripts the page is not
	redrawn and what was typed stays.

	The Show control needs scripts, so it is drawn once they run: never a button that does nothing.

	Props:
	- `id` — the input's id; the reason's is `«id»-error`.
	- `name` — the form field. Default `password`.
	- `label` — the label's text, e.g. "Password". It also names the Show control: "Show password".
	- `autocomplete` — `new-password` where one is chosen (the phone offers to make and save one),
	  `current-password` where one is asked for.
	- `error` — why it was refused, or `''`.
	- `field` — bindable: the input, for moving focus to it.

	```svelte
	<PasswordField id="password" label="Password" autocomplete="new-password" error={errors.password} />
	```
-->
<script lang="ts">
	import { onMount } from 'svelte';

	type Props = {
		id: string;
		name?: string;
		label: string;
		autocomplete: 'new-password' | 'current-password';
		error?: string;
		field?: HTMLInputElement;
	};

	let {
		id,
		name = 'password',
		label,
		autocomplete,
		error = '',
		field = $bindable()
	}: Props = $props();

	let shown = $state(false);
	let scripted = $state(false);

	onMount(() => {
		scripted = true;
	});
</script>

<div class="field">
	<label for={id}>{label}</label>
	<div class="row">
		<input
			bind:this={field}
			{id}
			{name}
			type={shown ? 'text' : 'password'}
			required
			{autocomplete}
			autocapitalize="none"
			autocorrect="off"
			spellcheck="false"
			aria-invalid={error ? 'true' : undefined}
			aria-describedby={error ? `${id}-error` : undefined}
		/>
		{#if scripted}
			<button
				class="btn btn-quiet"
				type="button"
				aria-label="{shown ? 'Hide' : 'Show'} {label.toLowerCase()}"
				onclick={() => (shown = !shown)}
			>
				{shown ? 'Hide' : 'Show'}
			</button>
		{/if}
	</div>
	{#if error}
		<p class="error-text" id="{id}-error">{error}</p>
	{/if}
</div>

<style>
	.row {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}

	input {
		flex: 1;
		min-width: 0;
	}

	/* As wide as "Show" and "Hide" both need, so the field does not change width on a tap. */
	.btn {
		flex: none;
		min-width: 4.25rem;
		padding-inline: var(--space-2);
	}
</style>
