<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import SubmitButton from '#lib/components/SubmitButton.svelte';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import { shortLinkPath } from '#lib/short-link.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const handle = $derived(`@${data.username}`);
	// Sign in and sign up both come back here.
	const nextQuery = $derived(`?next=${encodeURIComponent(shortLinkPath(data.username))}`);

	/** What became of the last Add: from `form` on a page drawn without scripts, then `ondone`. */
	let addLine = $state(untrack(() => form?.add?.message ?? ''));
	let adding = $state(false);
</script>

<!--
	The username in the address and nothing else: never the person's name, nor whether anybody has
	this username. A chat app's preview reads these tags.
-->
<svelte:head>
	<title>{handle} · Catchup</title>
	<meta name="robots" content="noindex" />
	<meta property="og:title" content="{handle} on Catchup" />
	<meta property="og:image" content="{page.url.origin}/og.png" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="Catchup" />
	<meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<section class="stack">
	<h1 class="page-title">{handle}</h1>
	{#if data.user}
		<form
			class="stack add"
			method="POST"
			action="?/add"
			use:enhance={enhanceInPlace({
				onfailure: (message) => (addLine = message),
				onsending: (now) => (adding = now),
				ondone: (result) => {
					if (result.type !== 'success' && result.type !== 'failure') return;
					const answer = result.data?.add as { message?: string } | undefined;
					addLine = answer?.message ?? '';
				}
			})}
		>
			<SubmitButton sending={adding} primary block>Add</SubmitButton>
			<!-- Always in the page, so that screen readers announce its text when it changes. -->
			<p class="status" class:idle={!addLine} role="status">{addLine}</p>
		</form>
	{:else}
		<a class="btn btn-primary btn-block" href="{resolve('/join')}{nextQuery}">Create an account</a>
		<a class="btn btn-block" href="{resolve('/welcome')}{nextQuery}">Sign in</a>
	{/if}
</section>

<style>
	/* Its status line is positioned when empty: keep it under the bottom bar's taps. */
	.add {
		isolation: isolate;
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.status.idle {
		position: absolute;
	}
</style>
