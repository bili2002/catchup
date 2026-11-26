<script lang="ts">
	import { enhance } from '$app/forms';
	import ShareButton from '#lib/components/ShareButton.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const INVITE_TEXT = 'Join me on Catchup, so we can tell each other when we are free for a call:';

	// Each confirm step is a <details>: it opens without waiting for the page's scripts.
	function close(element: Element): void {
		const details = element.closest('details');
		if (details) details.open = false;
	}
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
					<details name="remove-friend">
						<summary>
							<span class="name">{friend.displayName}</span>
							<span class="remove">Remove</span>
						</summary>
						<div class="stack confirm">
							<p>Remove {friend.displayName}? You'll stop seeing each other's free slots.</p>
							<form class="row" method="POST" action="?/remove" use:enhance>
								<input type="hidden" name="friendId" value={friend.id} />
								<button class="btn btn-danger" type="submit">Remove {friend.displayName}</button>
								<button
									class="btn btn-quiet"
									type="button"
									onclick={(event) => close(event.currentTarget)}
								>
									Cancel
								</button>
							</form>
						</div>
					</details>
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

		<details>
			<summary><span class="new">Get a new link</span></summary>
			<div class="stack confirm">
				<p>Links you already shared will stop working.</p>
				<form
					class="row"
					method="POST"
					action="?/rotate"
					use:enhance={({ formElement }) =>
						async ({ update }) => {
							await update();
							close(formElement);
						}}
				>
					<button class="btn btn-danger" type="submit">Yes, get a new link</button>
					<button
						class="btn btn-quiet"
						type="button"
						onclick={(event) => close(event.currentTarget)}
					>
						Cancel
					</button>
				</form>
			</div>
		</details>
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
		padding-block: var(--space-1);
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

	.name {
		min-width: 0;
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.remove,
	.new {
		color: var(--color-accent);
		font-weight: 600;
	}

	.confirm {
		gap: var(--space-2);
		padding-block: var(--space-2);
	}

	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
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
