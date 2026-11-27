<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const asksForName = $derived(data.state === 'join' || data.state === 'setup');

	// A link to a slot is shared into a chat of people who mostly joined long ago. One of them who
	// opens it where they are not signed in must read "Already joined?" before the name field, or
	// they become a second person. It goes by the address alone, never by what became of the slot.
	const alreadyJoinedFirst = $derived(data.state === 'join' && data.next.startsWith('/slots/'));

	// With scripts running, a second tap on Join while the first is on its way does nothing.
	// (Once the first has answered, the server treats a signed-in browser's `join` as `connect`.)
	let joining = $state(false);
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
		Already joined? On the phone or browser you used before, open Settings → Add another device.
	</p>
{/snippet}

<section class="stack">
	{#if data.state === 'invalid'}
		<h1 class="page-title">This link doesn't work any more</h1>
		<p>{data.invalidMessage}</p>
	{:else if asksForName}
		{#if data.state === 'setup'}
			<h1 class="page-title">Set up Catchup</h1>
			<p>
				You're the first one here. Pick the name your friends will see; there is no password and
				nothing to install.
			</p>
		{:else}
			<h1 class="page-title">{data.inviterName} invited you</h1>
			{#if alreadyJoinedFirst}{@render alreadyJoined()}{/if}
			<p>
				Catchup is a small private page where friends tell each other when they're free for a call.
				There is no password and nothing to install: type your name and you're in.
			</p>
		{/if}
		<form
			class="stack"
			method="POST"
			action="?/join"
			use:enhance={() => {
				joining = true;
				return async ({ update }) => {
					await update();
					joining = false;
				};
			}}
		>
			<input type="hidden" name="next" value={data.next} />
			<div class="field">
				<label for="name">Your name</label>
				<!-- No maxlength: browsers count an emoji as two, the server (the 40 limit) as one. -->
				<input
					id="name"
					name="name"
					required
					autocomplete="given-name"
					autocapitalize="words"
					enterkeyhint="go"
					value={form?.name ?? ''}
					aria-invalid={form?.message ? 'true' : undefined}
					aria-describedby={form?.message ? 'name-error' : undefined}
				/>
				{#if form?.message}
					<p class="error-text" id="name-error">{form.message}</p>
				{/if}
			</div>
			<button class="btn btn-primary btn-block" type="submit" disabled={joining}>Join</button>
		</form>
	{:else if data.state === 'connect'}
		<h1 class="page-title">{data.inviterName} invited you</h1>
		<p>Once you're connected, you see each other's free slots.</p>
		<form method="POST" action="?/connect">
			<input type="hidden" name="next" value={data.next} />
			<button class="btn btn-primary btn-block" type="submit">
				Connect with {data.inviterName}
			</button>
		</form>
		{#if form?.message}
			<p class="error-text">{form.message}</p>
		{/if}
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
