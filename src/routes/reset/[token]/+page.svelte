<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import PasswordField from '#lib/components/PasswordField.svelte';
	import SubmitButton from '#lib/components/SubmitButton.svelte';
	import UsernameField from '#lib/components/UsernameField.svelte';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// With scripts a refused post does not load the page again: a link that turned out to be
	// used up or expired says so through `form`.
	const gone = $derived(form?.gone === true);

	// A refusal is about one field, and shown under it, or about none (a busy server), and shown
	// in the status line with a post that never reached the server.
	const fault = $derived(form?.field ?? null);
	let undelivered = $state('');
	const status = $derived(undelivered || (form?.message && !form.field ? form.message : ''));

	let sending = $state(false);
	let usernameField = $state<HTMLInputElement>();
	let passwordField = $state<HTMLInputElement>();
</script>

<!-- Whose link this is appears on the page only: never in the title or in a tag a preview reads. -->
<svelte:head>
	<title>New password · Catchup</title>
</svelte:head>

<section class="stack">
	{#if gone || data.state === 'invalid'}
		<h1 class="page-title">This link can't be used any more</h1>
		<p>Ask the friend who invited you to get you a new one.</p>
	{:else if data.state === 'used'}
		<h1 class="page-title">Already used: you're signed in</h1>
		<p><a class="btn btn-primary" href={resolve('/')}>Go to the feed</a></p>
	{:else}
		<h1 class="page-title">New password for {data.displayName}</h1>
		<form
			class="stack"
			method="POST"
			action="?/set"
			use:enhance={enhanceInPlace({
				onfailure: (message) => (undelivered = message),
				onsending: (now) => (sending = now),
				unchanged: 'the password was not changed',
				ondone: (result) => {
					// The refusal has been applied by now: `fault` is the new one.
					if (result.type !== 'failure') return;
					(fault === 'username' ? usernameField : passwordField)?.focus();
				}
			})}
		>
			<!--
				Somebody who has a username keeps it: it is here, read-only, so that the phone saves
				the new password with it. Somebody who has none chooses one now.
			-->
			{#if data.username === null}
				<UsernameField
					bind:field={usernameField}
					value={form?.username ?? ''}
					example
					error={fault === 'username' ? form?.message : ''}
				/>
			{:else}
				<UsernameField value={data.username} readonly />
			{/if}
			<PasswordField
				bind:field={passwordField}
				id="password"
				label="New password"
				autocomplete="new-password"
				error={fault === 'password' ? form?.message : ''}
			/>
			<p class="muted">Signs you out on your other devices.</p>
			{#if data.signsOut}
				<p class="card">Saving signs {data.signsOut} out of this browser.</p>
			{/if}
			<SubmitButton {sending} primary block>Save</SubmitButton>
			<!-- Always in the page, so that screen readers announce its text when it changes. -->
			<p class="error-text status" class:idle={!status} role="status">{status}</p>
		</form>
	{/if}
</section>

<style>
	/* A name may be 40 characters with no space in it: break it, never scroll. */
	.page-title {
		overflow-wrap: anywhere;
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.status.idle {
		position: absolute;
	}
</style>
