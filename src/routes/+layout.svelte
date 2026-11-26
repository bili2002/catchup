<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import favicon from '#lib/assets/favicon.svg';
	import { TZ_COOKIE } from '#lib/time.ts';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const path = $derived(page.url.pathname);
	const tabs = [
		{
			href: '/',
			label: 'Feed',
			icon: 'M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z'
		},
		{
			href: '/friends',
			label: 'Friends',
			icon: 'M9 11a3.25 3.25 0 1 0 0-6.5A3.25 3.25 0 0 0 9 11Zm-6 8c0-3 2.7-5 6-5s6 2 6 5M16 4.8a3.25 3.25 0 0 1 0 6.1M17.5 14.3c2.1.6 3.5 2.3 3.5 4.7'
		},
		{
			href: '/settings',
			label: 'Settings',
			icon: 'M4 7h9m4 0h3M4 17h3m4 0h9M15 4.75v4.5M9 14.75v4.5'
		}
	];

	function isCurrent(href: string): boolean {
		return href === '/' ? path === '/' : path === href || path.startsWith(href + '/');
	}

	// Tell the server which zone to render times in. Rewritten on every visit because Safari
	// keeps script-written cookies for only a week.
	onMount(() => {
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		if (!tz) return;
		document.cookie = `${TZ_COOKIE}=${encodeURIComponent(tz)}; path=/; max-age=31536000; samesite=lax`;
		// This page was rendered for another zone (first visit, or the person travelled): redo it.
		if (data.tz !== tz) void invalidateAll();
	});
</script>

<svelte:head>
	<title>Catchup</title>
	<link rel="icon" href={favicon} />
</svelte:head>

<!--
	The tab and "I'm free" targets are plain paths: `resolve()` accepts only routes that exist, these
	screens arrive in later issues, and the app is always served from the root.
-->
<!-- eslint-disable svelte/no-navigation-without-resolve -->
<div class="app">
	<header class="app-header">
		<a class="app-name" href="/">Catchup</a>
	</header>

	<main class="app-main" class:with-nav={data.user !== null}>
		{@render children()}
	</main>

	{#if data.user}
		<div class="app-footer">
			{#if path !== '/new'}
				<a class="btn btn-primary free-button" href="/new">
					<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
						<path d="M12 5v14M5 12h14" />
					</svg>
					I'm free
				</a>
			{/if}
			<nav class="app-nav" aria-label="Main">
				{#each tabs as tab (tab.href)}
					<a href={tab.href} aria-current={isCurrent(tab.href) ? 'page' : undefined}>
						<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
							<path d={tab.icon} />
						</svg>
						{tab.label}
					</a>
				{/each}
			</nav>
		</div>
	{/if}
</div>

<style>
	.app {
		display: flex;
		flex-direction: column;
		min-height: 100dvh;
	}

	.app-header {
		padding: calc(var(--space-3) + env(safe-area-inset-top))
			max(var(--space-4), env(safe-area-inset-right)) var(--space-3)
			max(var(--space-4), env(safe-area-inset-left));
	}

	.app-name {
		display: inline-flex;
		align-items: center;
		min-height: var(--tap);
		color: var(--color-text);
		font-size: var(--text-lg);
		font-weight: 700;
		letter-spacing: -0.01em;
		text-decoration: none;
	}

	.app-header,
	.app-main,
	.app-nav {
		width: 100%;
		max-width: var(--page-width);
		margin-inline: auto;
	}

	.app-main {
		flex: 1;
		padding: var(--space-2) max(var(--space-4), env(safe-area-inset-right))
			calc(var(--space-6) + env(safe-area-inset-bottom))
			max(var(--space-4), env(safe-area-inset-left));
	}

	/* Room for the floating "I'm free" button, so it never covers the last thing on a page. */
	.app-main.with-nav {
		padding-bottom: calc(var(--tap) + var(--space-6));
	}

	.app-footer {
		position: sticky;
		bottom: 0;
		border-top: 1px solid var(--color-border);
		background: var(--color-surface);
	}

	.free-button {
		position: absolute;
		/* Over the page column: at its right edge on a wide screen, the viewport's on a phone. */
		right: max(
			var(--space-4),
			env(safe-area-inset-right),
			calc(50% - var(--page-width) / 2 + var(--space-4))
		);
		bottom: calc(100% + var(--space-4));
		min-height: 3.25rem;
		padding-inline: var(--space-5);
		font-size: var(--text-lg);
		box-shadow: var(--shadow);
	}

	.app-nav {
		display: flex;
		padding: 0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
	}

	.app-nav a {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 2px;
		min-height: 3.5rem;
		color: var(--color-muted);
		font-size: var(--text-sm);
		font-weight: 600;
		text-decoration: none;
		-webkit-tap-highlight-color: transparent;
	}

	.app-nav a[aria-current='page'] {
		color: var(--color-accent);
	}

	svg {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	.free-button svg {
		stroke-width: 2.4;
	}
</style>
