<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { autoRefresh } from '#lib/auto-refresh.ts';
	import SlotCard from '#lib/components/SlotCard.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/**
	 * How often the feed asks again. Each answer is cut into sections afresh on the server, so
	 * this is also what takes an ended slot off the page and moves one that has begun up to "Now".
	 */
	const REFRESH_MS = 30_000;

	onMount(() => autoRefresh(REFRESH_MS));
</script>

<section class="stack">
	<!-- The name says whose session this is. -->
	<h1 class="page-title">Hi, {data.user?.displayName}</h1>

	{#if data.needsCredentials}
		<!-- For somebody who joined before there were passwords. It leads to the form in Settings. -->
		<a class="card credentials" href={resolve('/settings')}>
			Choose a username and password to sign in on any device
		</a>
	{/if}

	{#if !data.hasFriends}
		<!-- Shown above my own slots too: with no friends, nobody can see those yet. -->
		<div class="card stack">
			<p>
				This is where you see when your friends are free for a call. Only friends see each other's
				times, so start by sending a friend your invite link.
			</p>
			<p><a class="btn btn-primary" href={resolve('/friends')}>Share your invite link</a></p>
		</div>
	{:else if data.sections.length === 0}
		<div class="card stack">
			<p class="nobody">Nobody's free right now</p>
			<p class="muted">Tell your friends when you are.</p>
			<p><a class="btn btn-primary" href={resolve('/new')}>I'm free</a></p>
		</div>
	{/if}

	{#each data.sections as section, at (section.title)}
		<section class="stack" aria-labelledby="feed-section-{at}">
			<h2 id="feed-section-{at}">{section.title}</h2>
			<!-- The role is not redundant: Safari stops calling it a list once its bullets are gone. -->
			<ul role="list">
				{#each section.rows as row (row.id)}
					<li><SlotCard {row} tz={data.tz} /></li>
				{/each}
			</ul>
		</section>
	{/each}
</section>

<style>
	/* A name may be 40 characters with no space in it: break it, never scroll. */
	.page-title {
		overflow-wrap: anywhere;
	}

	.credentials {
		font-weight: 600;
		text-decoration: none;
	}

	section section {
		gap: var(--space-2);
	}

	h2 {
		color: var(--color-muted);
		font-size: var(--text-md);
		font-weight: 700;
	}

	ul {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.nobody {
		font-size: var(--text-lg);
		font-weight: 700;
	}
</style>
