<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance, type ActionResult } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import PasswordField from '#lib/components/PasswordField.svelte';
	import SubmitButton from '#lib/components/SubmitButton.svelte';
	import UsernameField from '#lib/components/UsernameField.svelte';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const asksWhoTheyAre = $derived(data.state === 'join' || data.state === 'setup');

	// Where to go after joining. A refusal is shown at the action's address, which has no
	// `?next=` for the load to read: the refusal brings it back.
	const next = $derived(form?.next ?? data.next);

	// A link to a slot is shared into a chat of people who mostly joined long ago. One of them who
	// opens it where they are not signed in must read "Already joined?" before the name field, or
	// they become a second person. It goes by the address alone, never by what became of the slot.
	const alreadyJoinedFirst = $derived(data.state === 'join' && next.startsWith('/slots/'));

	// For the address of the sign-in screen: set to come back to this link, and through it to
	// where the link was going. A link that does not exist is not worth coming back to.
	const signInQuery = $derived.by(() => {
		if (data.state !== 'join') return '';
		const here = page.url.pathname + (next === '/' ? '' : `?next=${encodeURIComponent(next)}`);
		return `?next=${encodeURIComponent(here)}`;
	});

	// A refusal is about one field, and shown under it, or about none (a dead link, a busy
	// server), and shown in the status line with a post that never reached the server.
	const fault = $derived(form?.field ?? null);
	let undelivered = $state('');
	const status = $derived(undelivered || (form && !form.field ? form.message : ''));

	// With scripts running, a second tap on Join while the first is on its way does nothing.
	// (Once the first has answered, the server treats a signed-in browser's `join` as `connect`.)
	let sending = $state(false);

	// What is typed in the name field is the field's own from the first drawing on (which, without
	// scripts, is of a refused post: the name as it was typed). Were it an attribute following
	// `form`, it would be written again, over what has been typed, as soon as a post starts.
	let name = $state(untrack(() => form?.name ?? ''));

	let nameField = $state<HTMLInputElement>();
	let usernameField = $state<HTMLInputElement>();
	let passwordField = $state<HTMLInputElement>();

	/**
	 * After a refused post made with scripts: focus goes to the field the reason is under. (The
	 * refusal has been applied by now, so `fault` is the new one.)
	 */
	function focusFault(result: ActionResult): void {
		if (result.type !== 'failure' || !fault) return;
		({ name: nameField, username: usernameField, password: passwordField })[fault]?.focus();
	}
</script>

<svelte:head>
	<title>{data.inviterName ? `${data.inviterName} invited you` : 'Join'} · Catchup</title>
	<!--
		The card a chat app draws for a shared slot link: its fetch, signed out, is sent on to this
		screen. No time (the reader's zone is not known there) and no address (it carries a token).
	-->
	{#if data.preview}
		<meta property="og:title" content={data.preview.title} />
		<meta property="og:description" content={data.preview.description} />
		<meta property="og:image" content="{page.url.origin}/og.png" />
		<meta property="og:image:width" content="1200" />
		<meta property="og:image:height" content="630" />
		<meta property="og:type" content="website" />
		<meta property="og:site_name" content="Catchup" />
		<meta name="twitter:card" content="summary_large_image" />
	{/if}
</svelte:head>

{#snippet alreadyJoined()}
	<p class="card muted">
		Already joined? <a class="roomy" href="{resolve('/welcome')}{signInQuery}">Sign in</a>
	</p>
{/snippet}

<section class="stack">
	{#if data.state === 'invalid'}
		<h1 class="page-title">This link doesn't work any more</h1>
		<p>{data.invalidMessage}</p>
	{:else if asksWhoTheyAre}
		{#if data.state === 'setup'}
			<h1 class="page-title">Set up Catchup</h1>
		{:else}
			<h1 class="page-title">{data.inviterName} invited you</h1>
			{#if alreadyJoinedFirst}{@render alreadyJoined()}{/if}
			<p>
				Catchup is a small private page where friends tell each other when they're free for a call.
			</p>
		{/if}
		<form
			class="stack"
			method="POST"
			action="?/join"
			use:enhance={enhanceInPlace({
				onfailure: (message) => (undelivered = message),
				onsending: (now) => (sending = now),
				unchanged: "you haven't joined yet",
				ondone: focusFault
			})}
		>
			<input type="hidden" name="next" value={next} />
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
					<p class="error-text" id="name-error">{form?.message}</p>
				{/if}
			</div>
			<!--
				Somebody who joined before and types the username they already have must not be told
				only to pick another: that is how one person becomes two.
			-->
			<UsernameField
				bind:field={usernameField}
				value={form?.username ?? ''}
				example
				error={fault !== 'username'
					? ''
					: form?.code === 'username_taken'
						? "That one is taken. Pick another, or if it's yours, "
						: form?.message}
			>
				{#snippet more()}
					{#if form?.code === 'username_taken'}<a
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
				error={fault === 'password' ? form?.message : ''}
			/>
			<SubmitButton {sending} primary block>Join</SubmitButton>
			<!-- Always in the page, so that screen readers announce its text when it changes. -->
			<p class="error-text status" class:idle={!status} role="status">{status}</p>
		</form>
	{:else if data.state === 'connect'}
		<h1 class="page-title">{data.inviterName} invited you</h1>
		<p>Once you're connected, you see each other's free slots.</p>
		<form method="POST" action="?/connect">
			<input type="hidden" name="next" value={next} />
			<button class="btn btn-primary btn-block" type="submit">
				Connect with {data.inviterName}
			</button>
		</form>
		<p class="error-text status" class:idle={!status} role="status">{status}</p>
	{:else if data.state === 'friends'}
		<h1 class="page-title">You and {data.inviterName} are already connected</h1>
		<p class="muted">There's nothing more to do: you see each other's free slots.</p>
		<p><a class="btn btn-primary" href={resolve('/')}>Go to the feed</a></p>
	{:else}
		<h1 class="page-title">This is your own invite link</h1>
		<p class="muted">Send it to a friend: opening it connects the two of you.</p>
		<p><a class="btn btn-primary" href={resolve('/')}>Go to the feed</a></p>
	{/if}

	{#if !data.user && data.state !== 'setup' && !alreadyJoinedFirst}
		{@render alreadyJoined()}
	{/if}
</section>

<style>
	/* A link in a sentence, with room around it for a thumb. */
	.roomy {
		display: inline-block;
		margin-block: calc(-1 * var(--space-3));
		padding-block: var(--space-3);
		font-weight: 600;
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.status.idle {
		position: absolute;
	}
</style>
