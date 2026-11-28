<script lang="ts">
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import ShareButton from '#lib/components/ShareButton.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const INVITE_TEXT = 'Join me on Catchup, so we can tell each other when we are free for a call:';

	let heading = $state<HTMLHeadingElement>();
	/** Said in the status line after a removal made with scripts running. */
	let removed = $state('');

	// The row that had focus is gone: put focus on the heading and say what happened.
	function afterRemoving(name: string): void {
		removed = `Removed ${name}.`;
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
						Remove {friend.displayName}? You'll stop seeing each other's free slots. They can
						connect again with your invite link unless you get a new one.
					</ConfirmDetails>
				</li>
			{/each}
		</ul>
	{/if}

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
