<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { asset, resolve } from '$app/paths';
	import { page } from '$app/state';
	import { accentStyle } from '#lib/accent.ts';
	import { watchInstallPrompt } from '#lib/install-prompt.svelte.ts';
	import { TZ_COOKIE } from '#lib/time.ts';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const path = $derived(page.url.pathname);
	// A catch-up's own page has no floating "I'm free" button (nor room kept for it): it would lie
	// over that page's chat field, Send, and the reason under them.
	const onCatchUp = $derived(page.route.id === '/slots/[id]');
	const tabs = [
		{
			route: '/',
			label: 'Feed',
			icon: 'M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z'
		},
		{
			route: '/week',
			label: 'Week',
			icon: 'M5 6h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1ZM4 10.5h16M8 3.75v4M16 3.75v4'
		},
		{
			route: '/friends',
			label: 'Friends',
			icon: 'M9 11a3.25 3.25 0 1 0 0-6.5A3.25 3.25 0 0 0 9 11Zm-6 8c0-3 2.7-5 6-5s6 2 6 5M16 4.8a3.25 3.25 0 0 1 0 6.1M17.5 14.3c2.1.6 3.5 2.3 3.5 4.7'
		},
		{
			route: '/settings',
			label: 'Settings',
			icon: 'M4 7h9m4 0h3M4 17h3m4 0h9M15 4.75v4.5M9 14.75v4.5'
		}
	] as const;

	function isCurrent(route: string): boolean {
		return route === '/' ? path === '/' : path === route || path.startsWith(route + '/');
	}

	// A signed-in page on an iPhone or iPad carries a sign-in code in its manifest address, so
	// that the copy added to the Home Screen can start as the same person. This link is the only
	// use of `data.manifestCode`: never show it, log it or put it in an address people see.
	const manifestHref = $derived(
		resolve('/manifest.webmanifest') +
			(data.manifestCode ? `?c=${encodeURIComponent(data.manifestCode)}` : '')
	);

	// From the first moment: the browser offers its install prompt once per page load.
	onMount(watchInstallPrompt);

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
	<link rel="icon" type="image/png" href={asset('icons/icon-192.png')} />
	<link rel="manifest" href={manifestHref} />
</svelte:head>

<!-- The colour picked for this device, on everything inside: see `#lib/accent.ts`. -->
<div class="app" style={accentStyle(data.accent)}>
	<header class="app-header">
		<a class="app-name" href={resolve('/')}>Catchup</a>
	</header>

	<main class="app-main" class:with-nav={data.user !== null && !onCatchUp}>
		{@render children()}
	</main>

	{#if data.user}
		<div class="app-footer">
			{#if path !== '/new' && !onCatchUp}
				<a
					class="btn btn-primary free-button"
					class:beside-grid={path === '/week'}
					href={resolve('/new')}
				>
					<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
						<path d="M12 5v14M5 12h14" />
					</svg>
					I'm free
				</a>
			{/if}
			<nav class="app-nav" aria-label="Main">
				{#each tabs as tab (tab.route)}
					<a href={resolve(tab.route)} aria-current={isCurrent(tab.route) ? 'page' : undefined}>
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

	/*
	 * From 56rem the week screen's grid is wider than the page column (see its own styles), and a
	 * button floating over the column would lie on the days while they scroll under it. There the
	 * button sits in the bar instead, right of the tabs and in line with the grid's right edge:
	 * the bar is already in front of the page, so the button covers nothing more.
	 *
	 * The breakpoint and the grid's width (`min(100vw - 4rem, 70rem)`, its `--wide`) are the week
	 * screen's own, from the media block at the end of `src/routes/week/+page.svelte`: change
	 * them in both places. `week.e2e.ts` checks that the two edges meet.
	 */
	@media (min-width: 56rem) {
		.free-button.beside-grid {
			top: 0.375rem;
			right: max(env(safe-area-inset-right), calc((100% - min(100vw - 4rem, 70rem)) / 2));
			bottom: calc(0.375rem + env(safe-area-inset-bottom));
			min-height: var(--tap);
			font-size: var(--text-md);
			box-shadow: none;
		}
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
