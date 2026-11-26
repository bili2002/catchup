<script lang="ts">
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
		{#if data.currentName}
			<p class="muted">
				This browser is signed in as {data.currentName} at the moment. Signing in replaces that.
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
	{/if}
</section>
