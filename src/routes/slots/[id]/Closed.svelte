<!--
	@component
	A slot with nothing left for the viewer to do on it: taken by someone else, cancelled, lost by
	a moment, or gone. The heading, an optional line under it, and the way back to the feed.

	Props:
	- `heading` — the page's headline.
	- `detail` — optional: one muted line under the heading.
-->
<script lang="ts">
	import { resolve } from '$app/paths';

	type Props = { heading: string; detail?: string };

	let { heading, detail }: Props = $props();
</script>

<div class="stack">
	<h1 class="page-title">{heading}</h1>
	{#if detail}<p class="muted">{detail}</p>{/if}
	<p><a class="btn btn-primary" href={resolve('/')}>See who else is free</a></p>
</div>
