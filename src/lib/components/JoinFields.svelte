<!--
	@component
	The three fields of joining: name, username and password, with the reason a post was refused
	under the field it is about. The same on an invite link (`/join/[token]`) and on the sign-up
	page (`/join`), with the same words.

	Props:
	- `answer` — the refusal the action answered (`joinRefusal`), or nothing: the name and username
	  as typed, the field at fault and why. Read when the fields are first drawn (the name and
	  username) and whenever it changes (the reason).
	- `signInQuery` — the query of the sign-in screen's address (`?next=…`, or `''`) for "sign in"
	  when the username typed is taken: somebody who joined before and types the username they
	  have must not be told only to pick another.

	`focus(field)` moves focus to one of the three, for after a refused post.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import PasswordField from '#lib/components/PasswordField.svelte';
	import UsernameField from '#lib/components/UsernameField.svelte';

	type Field = 'name' | 'username' | 'password';
	type Answer = {
		name?: string;
		username?: string;
		field?: Field | null;
		code?: string;
		message?: string;
	};

	let { answer, signInQuery }: { answer: Answer | null | undefined; signInQuery: string } =
		$props();

	const fault = $derived(answer?.field ?? null);

	// What is typed in the name field is the field's own from the first drawing on (which, without
	// scripts, is of a refused post: the name as it was typed). Were it an attribute following
	// `answer`, it would be written again, over what has been typed, as soon as a post starts.
	let name = $state(untrack(() => answer?.name ?? ''));

	let nameField = $state<HTMLInputElement>();
	let usernameField = $state<HTMLInputElement>();
	let passwordField = $state<HTMLInputElement>();

	/** Moves focus to `field`. */
	export function focus(field: Field): void {
		({ name: nameField, username: usernameField, password: passwordField })[field]?.focus();
	}
</script>

<div class="field">
	<label for="name">Your name</label>
	<!-- No maxlength: browsers count an emoji as two, the server (the 40 limit) as one. -->
	<input
		bind:this={nameField}
		id="name"
		name="name"
		required
		autocomplete="name"
		autocapitalize="words"
		bind:value={name}
		aria-invalid={fault === 'name' ? 'true' : undefined}
		aria-describedby={fault === 'name' ? 'name-error' : undefined}
	/>
	{#if fault === 'name'}
		<p class="error-text" id="name-error">{answer?.message}</p>
	{/if}
</div>
<!--
	Somebody who joined before and types the username they already have must not be told only to
	pick another: that is how one person becomes two.
-->
<UsernameField
	bind:field={usernameField}
	value={answer?.username ?? ''}
	example
	error={fault !== 'username'
		? ''
		: answer?.code === 'username_taken'
			? "That one is taken. Pick another, or if it's yours, "
			: answer?.message}
>
	{#snippet more()}
		{#if answer?.code === 'username_taken'}<a
				class="roomy"
				href="{resolve('/welcome')}{signInQuery}"
			>
				sign in
			</a>{/if}
	{/snippet}
</UsernameField>
<PasswordField
	bind:field={passwordField}
	id="password"
	label="Password"
	autocomplete="new-password"
	error={fault === 'password' ? answer?.message : ''}
/>

<style>
	/* A link in a sentence, with room around it for a thumb. */
	.roomy {
		display: inline-block;
		margin-block: calc(-1 * var(--space-3));
		padding-block: var(--space-3);
		font-weight: 600;
	}
</style>
