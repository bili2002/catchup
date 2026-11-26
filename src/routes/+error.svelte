<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	const notFound = $derived(page.status === 404);
</script>

<svelte:head>
	<title>{notFound ? 'Page not found' : 'Something went wrong'} · Catchup</title>
</svelte:head>

<section class="stack">
	{#if notFound}
		<h1 class="page-title">There's nothing at this address</h1>
		<p class="muted">The link may be mistyped, or the page may have moved.</p>
	{:else}
		<h1 class="page-title">That didn't work</h1>
		<!-- The real cause, so it can be passed on or retried with some idea of what happened. -->
		<p class="muted">{page.error?.message ?? 'Unknown error'} (error {page.status})</p>
		<p><button class="btn" type="button" onclick={() => location.reload()}>Try again</button></p>
	{/if}
	<p><a class="btn btn-primary" href={resolve('/')}>Back to Catchup</a></p>
</section>
