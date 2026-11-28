<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import ShareButton from '#lib/components/ShareButton.svelte';
	import SubmitButton from '#lib/components/SubmitButton.svelte';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import PendingRow from './PendingRow.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// What `?/add` answered a post made without scripts. With scripts each answer comes to
	// `ondone` instead: the page has several forms, and `form` is whichever posted last.
	const answered = untrack(() => form?.add);
	/** The username being typed. What was refused stays in the field. */
	let typed = $state(answered && 'typed' in answered ? answered.typed : '');
	/** The line under the field: what became of the last Add, or why it never arrived. */
	let addLine = $state(answered?.message ?? '');
	let adding = $state(false);

	const INVITE_TEXT = 'Join me on Catchup, so we can tell each other when we are free for a call:';
	const SHORT_LINK_TEXT = 'Add me on Catchup:';

	let heading = $state<HTMLHeadingElement>();
	/** `?/accept` made two people friends: it says so in the address it sends the page to. */
	const connected = (url: { searchParams: { has(name: string): boolean } }) =>
		url.searchParams.has('connected');
	const NOW_FRIENDS = "You're now friends";

	/**
	 * Said in the status line after a removal or an Accept made with scripts running, or, without
	 * them, an Accept that connected.
	 */
	let removed = $state(untrack(() => (connected(page.url) ? NOW_FRIENDS : '')));

	// The row that had focus is gone: put focus on the heading and say what happened.
	function afterRemoving(name: string): void {
		removed = `Removed ${name}.`;
		heading?.focus();
	}

	// A request's row is gone too. An Accept that connected is said; nothing else is.
	function afterRequest(location: string): void {
		removed = connected(new URL(location, page.url.href)) ? NOW_FRIENDS : '';
		heading?.focus();
	}
</script>

<svelte:head>
	<title>Friends · Catchup</title>
</svelte:head>

<section class="stack">
	<h1 class="page-title" tabindex="-1" bind:this={heading}>Friends</h1>
	<!-- The status lines are always in the page, so that screen readers announce their text. -->
	<p class="status" class:idle={!removed} role="status">{removed}</p>

	{#if data.requests.incoming.length > 0}
		<section class="card stack requests" aria-labelledby="requests-heading">
			<h2 id="requests-heading">Requests</h2>
			<ul class="pending-list">
				{#each data.requests.incoming as request (request.fromId)}
					<PendingRow
						fields={{ userId: request.fromId }}
						buttons={[
							{ action: '?/accept', label: 'Accept', spoken: request.displayName, primary: true },
							{ action: '?/decline', label: 'Decline', spoken: request.displayName }
						]}
						ondone={afterRequest}
					>
						{request.displayName}
						{#if request.username}<span class="muted username">{request.username}</span>{/if}
					</PendingRow>
				{/each}
			</ul>
		</section>
	{/if}

	<section class="card stack add">
		<form
			method="POST"
			action="?/add"
			class="field"
			use:enhance={enhanceInPlace({
				onfailure: (message) => (addLine = message),
				onsending: (now) => (adding = now),
				update: { reset: false },
				ondone: (result) => {
					if (result.type !== 'success' && result.type !== 'failure') return;
					const answer = result.data?.add as { message?: string } | undefined;
					addLine = answer?.message ?? '';
					if (result.type === 'success') typed = '';
				}
			})}
		>
			<label for="add-username">Username</label>
			<div class="add-row">
				<!-- Somebody else's username: never offer the person's own, saved with their password. -->
				<input
					id="add-username"
					name="username"
					required
					autocomplete="off"
					autocapitalize="none"
					autocorrect="off"
					spellcheck="false"
					enterkeyhint="send"
					bind:value={typed}
				/>
				<SubmitButton sending={adding} primary>Add</SubmitButton>
			</div>
			<p class="status add-line" class:idle={!addLine} role="status">{addLine}</p>
		</form>

		{#if data.requests.outgoing.length > 0}
			<ul class="pending-list">
				{#each data.requests.outgoing as request (request.username)}
					<PendingRow
						fields={{ username: request.username }}
						buttons={[{ action: '?/cancel', label: 'Cancel', spoken: request.username }]}
						ondone={afterRequest}
					>
						{request.username}
						<span class="muted requested">Requested</span>
					</PendingRow>
				{/each}
			</ul>
		{/if}
	</section>

	{#if data.friends.length === 0}
		<div class="card stack">
			{#if data.shortUrl}
				<p>Nobody here yet. Only your friends see the times you post, and you see only theirs.</p>
				<ShareButton text={SHORT_LINK_TEXT} url={data.shortUrl} label="Share your link" primary />
			{:else}
				<p>
					Nobody here yet. Only your friends see the times you post, and you see only theirs. Send a
					friend your invite link to connect.
				</p>
				<ShareButton
					text={INVITE_TEXT}
					url={data.inviteUrl}
					label="Share your invite link"
					primary
				/>
			{/if}
		</div>
	{:else}
		<ul class="friends">
			{#each data.friends as friend (friend.id)}
				<li class="card">
					<ConfirmDetails
						label="Remove"
						action="?/remove"
						confirmLabel="Remove {friend.displayName}"
						fields={{ friendId: friend.id }}
						ondone={() => afterRemoving(friend.displayName)}
					>
						{#snippet lead()}
							{friend.displayName}
							{#if friend.username}<span class="muted username">{friend.username}</span>{/if}
						{/snippet}
						Remove {friend.displayName}? You'll stop seeing each other's free slots.
						{#if !data.shortUrl}
							They can connect again with your invite link unless you get a new one.
						{/if}
					</ConfirmDetails>
				</li>
			{/each}
		</ul>
	{/if}

	{#if data.shortUrl}
		<!--
			The link is not printed: the Share button is the way to get it out. Opening it leads to a
			request. Slots shared from here still carry the invite token (`?via=`), which connects at
			once: stopping old slot links replaces it.
		-->
		<section class="card stack" aria-labelledby="link-heading">
			<h2 id="link-heading">Your link</h2>
			<p class="status new-link" class:idle={!form?.rotated} role="status">
				{form?.rotated ? 'Old slot links have stopped working.' : ''}
			</p>
			<ShareButton
				text={SHORT_LINK_TEXT}
				url={data.shortUrl}
				label="Share"
				primary={data.friends.length > 0}
			/>

			<ConfirmDetails
				label="Stop old slot links"
				action="?/rotate"
				confirmLabel="Yes, stop them"
				ondone={() => (removed = '')}
			>
				Slot links you already shared will stop connecting people.
			</ConfirmDetails>
		</section>
	{:else}
		<section class="card stack" aria-labelledby="invite-heading">
			<h2 id="invite-heading">Your invite link</h2>
			<!-- The link is not printed: the Share button is the way to get it out. -->
			<p class="status new-link" class:idle={!form?.rotated} role="status">
				{form?.rotated ? 'You have a new link. The old one has stopped working.' : ''}
			</p>
			<ShareButton
				text={INVITE_TEXT}
				url={data.inviteUrl}
				label="Share"
				primary={data.friends.length > 0}
			/>

			<ConfirmDetails
				label="Get a new link"
				action="?/rotate"
				confirmLabel="Yes, get a new link"
				ondone={() => (removed = '')}
			>
				Links you already shared will stop working.
			</ConfirmDetails>
		</section>
	{/if}
</section>

<style>
	h2 {
		font-size: var(--text-lg);
	}

	/* Focused from a script after a removal: no ring around the page's own title. */
	h1:focus {
		outline: none;
	}

	.friends {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.friends .card {
		padding-block: var(--space-1);
	}

	/* What the friend signs in with, under their name. */
	.username {
		display: block;
		font-size: var(--text-sm);
		font-weight: 400;
	}

	/* Their status lines are positioned when empty: keep them under the bottom bar's taps. */
	.requests,
	.add {
		isolation: isolate;
	}

	.pending-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.add-row {
		display: flex;
		gap: var(--space-2);
	}

	.add-row input {
		flex: 1;
		min-width: 0;
	}

	.requested {
		display: block;
		font-size: var(--text-sm);
		font-weight: 400;
	}

	.new-link {
		padding: var(--space-3);
		border-radius: var(--radius);
		background: var(--color-accent-soft);
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.status.idle {
		position: absolute;
		padding: 0;
	}
</style>
