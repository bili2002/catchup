<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import ShareButton from '#lib/components/ShareButton.svelte';
	import SubmitButton from '#lib/components/SubmitButton.svelte';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import type { PageProps } from './$types';
	import { joinedOn, resetLinkText } from './people-page.ts';

	let { data, form }: PageProps = $props();

	/** Whose button is waiting for its answer, with scripts running. */
	let sendingFor = $state<string | null>(null);
	/** Why the last tap changed nothing, when it never reached the server. */
	let undelivered = $state('');

	/** Each person's row, for putting focus in it. */
	const rows: Record<string, HTMLLIElement | undefined> = $state({});

	/**
	 * After a link was made, focus goes to what it was made for: "Copy link", which is drawn as
	 * the first button of that person's row. (After a refusal the first button is the one that
	 * was tapped.)
	 */
	async function focusRow(personId: string): Promise<void> {
		await tick();
		rows[personId]?.querySelector('button')?.focus();
	}

	const madeFor = $derived(
		form?.resetUrl ? data.people.find((person) => person.id === form.userId) : undefined
	);
	const failure = $derived(undelivered || form?.message || '');
	// Sighted people see the "Copy link" button appear in the row they tapped; this is the same
	// news for a screen reader, and is not drawn.
	const made = $derived(madeFor ? `A reset link for ${madeFor.displayName} is ready to copy.` : '');
</script>

<svelte:head>
	<title>People · Catchup</title>
</svelte:head>

<section class="stack">
	<h1 class="page-title">People</h1>
	<!-- Always in the page, so that screen readers announce its text when it changes. -->
	<p class="error-text status" class:idle={!failure} role="status">{failure}</p>
	<p class="unseen" role="status">{made}</p>

	<!-- The role is not redundant: Safari stops calling it a list once its bullets are gone. -->
	<ul class="people" role="list">
		{#each data.people as person (person.id)}
			<li class="card stack" bind:this={rows[person.id]}>
				<div>
					<p class="name">{person.displayName}</p>
					<p class="muted small">
						{person.username ?? 'no username yet'} · joined {joinedOn(person.joinedAt, data.tz)}
					</p>
				</div>
				{#if form?.resetUrl && form.userId === person.id}
					<!-- The link is not printed: the button is the way to get it out, once. -->
					<ShareButton
						text={resetLinkText(form.expiresAt, data.tz)}
						url={form.resetUrl}
						label="Copy link"
						copyOnly
						primary
					/>
				{/if}
				<form
					method="POST"
					action="?/reset"
					use:enhance={enhanceInPlace({
						onfailure: (message) => (undelivered = message),
						onsending: (now) => (sendingFor = now ? person.id : null),
						unchanged: 'no link was made',
						ondone: () => void focusRow(person.id)
					})}
				>
					<input type="hidden" name="userId" value={person.id} />
					<SubmitButton sending={sendingFor === person.id}>Create a reset link</SubmitButton>
				</form>
			</li>
		{/each}
	</ul>

	<p><a class="btn" href={resolve('/settings')}>Back to Settings</a></p>
</section>

<style>
	.people {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.people .card {
		gap: var(--space-3);
	}

	/* A name may be 40 characters with no space in it: break it, never scroll. */
	.name {
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.small {
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.status.idle {
		position: absolute;
	}

	/* For screen readers only. */
	.unseen {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
