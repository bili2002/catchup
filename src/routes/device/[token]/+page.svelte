<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Sign in · Catchup</title>
</svelte:head>

<section class="stack">
	{#if data.name}
		<h1 class="page-title">Sign in as {data.name}</h1>
		<p>This signs this phone or browser in to Catchup. The link works once.</p>
		{#if data.replacesName}
			<p class="card">
				This browser is signed in as {data.replacesName}, and signing in as {data.name} signs
				{data.replacesName} out here. To get back in as {data.replacesName} you'll need a sign-in link
				from another device where {data.replacesName} is signed in. If this is their only one, add another
				device first: there is no password to fall back on.
			</p>
		{/if}
		<form method="POST" action="?/signIn">
			<button class="btn btn-primary btn-block" type="submit">Sign in as {data.name}</button>
		</form>
	{:else}
		<h1 class="page-title">This sign-in link can't be used any more</h1>
		<p>A sign-in link works once, and only for a short while after it was made.</p>
		<p class="card">
			To get a new one, take the phone or browser where you're signed in, open Settings → Add
			another device, and open the new link here.
		</p>
		<!-- An app on the Home Screen has no address bar to open a new link in. -->
		<p>
			Opened Catchup from your Home Screen? A link can't be opened there, so
			<a href={resolve('/welcome')}>type a sign-in code</a> instead.
		</p>
	{/if}
</section>
