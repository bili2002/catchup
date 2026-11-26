<script lang="ts">
	import { enhance } from '$app/forms';
	import ShareButton from '#lib/components/ShareButton.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const INVITE_TEXT = 'Join me on Catchup, so we can tell each other when we are free for a call:';

	/** The friend whose "Remove" was tapped and is waiting for a yes or no. */
	let removing = $state<string | null>(null);
	let confirmingNewLink = $state(false);
</script>

<svelte:head>
	<title>Friends · Catchup</title>
</svelte:head>

<section class="stack">
	<h1 class="page-title">Friends</h1>

	{#if data.friends.length === 0}
		<div class="card stack">
			<p>
				Nobody here yet. Only your friends see the times you post, and you see only theirs. Send a
				friend your invite link to connect.
			</p>
			<ShareButton text={INVITE_TEXT} url={data.inviteUrl} label="Share your invite link" primary />
		</div>
	{:else}
		<ul class="friends">
			{#each data.friends as friend (friend.id)}
				<li class="card">
					{#if removing === friend.id}
						<p>Remove {friend.displayName}? You'll stop seeing each other's free slots.</p>
						<form
							class="row"
							method="POST"
							action="?/remove"
							use:enhance={() =>
								async ({ update }) => {
									await update();
									removing = null;
								}}
						>
							<input type="hidden" name="friendId" value={friend.id} />
							<button class="btn btn-danger" type="submit">Remove {friend.displayName}</button>
							<button class="btn btn-quiet" type="button" onclick={() => (removing = null)}>
								Cancel
							</button>
						</form>
					{:else}
						<div class="row">
							<span class="name">{friend.displayName}</span>
							<button
								class="btn btn-quiet"
								type="button"
								aria-label="Remove {friend.displayName}"
								onclick={() => (removing = friend.id)}
							>
								Remove
							</button>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}

	<section class="card stack" aria-labelledby="invite-heading">
		<h2 id="invite-heading">Your invite link</h2>
		<p class="link">{data.inviteUrl}</p>
		{#if form?.rotated}
			<p class="new-link" role="status">
				This is your new link, and the Share button now sends it. Links you shared before have
				stopped working.
			</p>
		{/if}
		<ShareButton
			text={INVITE_TEXT}
			url={data.inviteUrl}
			label="Share"
			primary={data.friends.length > 0}
		/>
		<p class="muted">Anyone who opens this link can connect with you.</p>

		{#if confirmingNewLink}
			<p>Links you already shared will stop working.</p>
			<form
				class="row"
				method="POST"
				action="?/rotate"
				use:enhance={() =>
					async ({ update }) => {
						await update();
						confirmingNewLink = false;
					}}
			>
				<button class="btn btn-danger" type="submit">Get a new link</button>
				<button class="btn btn-quiet" type="button" onclick={() => (confirmingNewLink = false)}>
					Cancel
				</button>
			</form>
		{:else}
			<p>
				<button class="btn btn-quiet" type="button" onclick={() => (confirmingNewLink = true)}>
					Get a new link
				</button>
			</p>
		{/if}
	</section>
</section>

<style>
	h2 {
		font-size: var(--text-lg);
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
		padding-block: var(--space-2);
	}

	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}

	.name {
		min-width: 0;
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.link {
		color: var(--color-muted);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	.new-link {
		padding: var(--space-3);
		border-radius: var(--radius);
		background: var(--color-accent-soft);
	}
</style>
