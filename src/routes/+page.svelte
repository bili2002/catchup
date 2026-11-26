<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<!-- Placeholder: the feed issue replaces this screen. -->
<section class="stack">
	<h1 class="page-title">Hi, {data.user?.displayName}</h1>
	<p class="muted">When a friend is free for a call, you'll see it here.</p>
</section>
