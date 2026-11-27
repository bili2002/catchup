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
		<!--
			Only a browser that is not signed in gets here (the load sends everybody else to the
			feed), and often nobody opened a link at all: an app on the Home Screen starts at its
			sign-in link every time, also long after that link was used and its person signed out. So
			what to do comes first, and what became of the link last.
		-->
		<h1 class="page-title">You're not signed in on this device</h1>
		<p>Type a sign-in code to get in.</p>
		<p>
			<a class="btn btn-primary btn-block" href={resolve('/welcome')}>Type a sign-in code</a>
		</p>
		<p class="muted">
			You get a code where you're signed in: open Settings → Install Catchup there and tap "Show a
			sign-in code".
		</p>
		<p class="card muted">
			This sign-in link can't be used any more: a link works once, and only for a short while after
			it was made. To get a new one, take the phone or browser where you're signed in, open Settings
			→ Add another device, and open the new link here.
		</p>
	{/if}
</section>
