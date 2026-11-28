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
			<p class="card">Signing in as {data.name} signs {data.replacesName} out of this browser.</p>
		{/if}
		<form method="POST" action="?/signIn">
			<button class="btn btn-primary btn-block" type="submit">Sign in as {data.name}</button>
		</form>
	{:else}
		<!--
			Only a browser that is not signed in gets here (the load sends everybody else to the
			feed), and often nobody opened a link at all: an app on the Home Screen starts at its
			sign-in link every time, also long after that link was used and its person signed out.
			So the one thing to do, and nothing about what became of the link.
		-->
		<h1 class="page-title">You're not signed in on this device</h1>
		<p><a class="btn btn-primary btn-block" href={resolve('/welcome')}>Sign in</a></p>
	{/if}
</section>
