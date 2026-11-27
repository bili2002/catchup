<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { asset, resolve } from '$app/paths';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import { installPrompt, promptInstall } from '#lib/install-prompt.svelte.ts';
	import { isInstalled, isLaunchPage } from '#lib/installed.ts';
	import { platformOf, type Platform } from '#lib/platform.ts';
	import { formatTime } from '#lib/time.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// The server guessed from the User-Agent; the browser knows better (an iPad calls itself a Mac).
	let detected = $state<Platform | null>(null);
	const platform = $derived(detected ?? data.platform);
	/** Opened from the Home Screen. Before scripts run, the stylesheet decides the same thing. */
	let installed = $state(false);

	onMount(() => {
		detected = platformOf(navigator.userAgent, navigator.maxTouchPoints);
		installed = isInstalled();
		// An iPhone that ignored the manifest's start address opens the app at whatever page was on
		// screen when it was added, and that is usually this one. Nobody launching the app wants
		// the install guide: go to the feed. Coming here from Settings is not a launch.
		if (installed && isLaunchPage()) void goto(resolve('/'), { replaceState: true });
	});

	/** What came of the install button: why nothing opened, or that the app is installed. */
	const installOutcome = $derived(
		installPrompt.failure ||
			(installPrompt.installed
				? platform === 'android'
					? 'Installed. Open Catchup from your Home screen.'
					: 'Installed. Catchup now has a window of its own.'
				: '')
	);

	let sending = $state(false);
	let failure = $state('');
	// "ABCD EFGH": two groups are easier to carry from one screen to another.
	const code = $derived(form?.code ? `${form.code.slice(0, 4)} ${form.code.slice(4)}` : '');
</script>

<svelte:head>
	<title>Install · Catchup</title>
</svelte:head>

<section class="stack" class:installed>
	<h1 class="page-title">Install Catchup</h1>

	<div class="card stack when-installed">
		<p class="all-set">You're all set.</p>
		<p class="muted">Catchup is installed here and opens from your Home Screen.</p>
		<p><a class="btn" href={resolve('/')}>Go to the feed</a></p>
	</div>

	<div class="stack unless-installed">
		{#if platform === 'ios'}
			<p>Put Catchup on your Home Screen and it opens like an app. Three steps:</p>
			<!-- The role is not redundant: Safari stops calling it a list once its numbers are gone. -->
			<ol class="steps" role="list">
				<li class="card">
					<svg class="picture" viewBox="0 0 48 48" aria-hidden="true">
						<path d="M24 30V7m0 0-7 7m7-7 7 7M16 20h-4v21h24V20h-4" />
					</svg>
					<p><span class="number">1.</span> Tap <strong>Share</strong> in Safari's toolbar.</p>
				</li>
				<li class="card">
					<svg class="picture" viewBox="0 0 48 48" aria-hidden="true">
						<rect x="8" y="8" width="32" height="32" rx="8" />
						<path d="M24 16v16m-8-8h16" />
					</svg>
					<p>
						<span class="number">2.</span> Scroll down, tap <strong>Add to Home Screen</strong>,
						then <strong>Add</strong>.
					</p>
				</li>
				<li class="card">
					<img class="picture" src={asset('icons/icon-192.png')} alt="" width="48" height="48" />
					<p>
						<span class="number">3.</span> Open <strong>Catchup</strong> from your Home Screen and
						tap <strong>Sign in as {data.user?.displayName}</strong>.
					</p>
				</li>
			</ol>
			<p class="muted small">
				No "Add to Home Screen" in the list? Open this page in Safari first.
			</p>
		{:else}
			<p>Install Catchup and it opens in a window of its own, like an app.</p>
			{#if installPrompt.available}
				<p>
					<button class="btn btn-primary" type="button" onclick={promptInstall}>
						Install Catchup
					</button>
				</p>
			{:else if !installPrompt.installed}
				<p class="card">
					{#if platform === 'android'}
						Open your browser's menu (⋮) and tap "Add to Home screen" or "Install app".
					{:else if data.safariOnMacOrIpad}
						In Safari on a Mac, open the File menu and choose "Add to Dock".
						<!-- Until the page's scripts have looked, this may be an iPad calling itself a Mac. -->
						{#if detected === null}
							On an iPad, tap Share, then "Add to Home Screen".
						{/if}
					{:else}
						Look for the install icon at the end of the address bar, or "Install Catchup" in your
						browser's menu. A browser with neither can't install pages; Catchup works the same in a
						tab.
					{/if}
				</p>
			{/if}
			<!-- Always in the page, so that screen readers announce its text when it changes. -->
			<p
				class="outcome"
				class:idle={!installOutcome}
				class:error-text={!!installPrompt.failure}
				role="status"
			>
				{installOutcome}
			</p>
		{/if}
	</div>

	<section class="card stack" aria-labelledby="code-heading">
		<h2 id="code-heading">Sign-in code</h2>
		<p class="muted">
			Does Catchup on your Home Screen ask for a sign-in code? Make one here and type it there.
		</p>
		<!-- An `output` is a status region: always in the page, announced when the code appears. -->
		<output class="code" class:idle={!code}>{code}</output>
		{#if form?.code}
			<p class="muted small">
				It works once, until {formatTime(form.expiresAt, data.tz)}. Anyone who types it is signed in
				as you, so keep it to yourself.
			</p>
		{/if}
		<form
			method="POST"
			action="?/code"
			use:enhance={enhanceInPlace({
				onfailure: (message) => (failure = message),
				onsending: (now) => (sending = now),
				unchanged: 'no code was made'
			})}
		>
			<button class="btn" type="submit" disabled={sending}>
				{form?.code ? 'Show a new code' : 'Show a sign-in code'}
			</button>
		</form>
		<p class="error-text outcome" class:idle={!failure} role="status">{failure}</p>
	</section>

	<p><a class="btn" href={resolve('/settings')}>Back to Settings</a></p>
</section>

<style>
	h2 {
		font-size: var(--text-lg);
	}

	/*
	 * Installed or not is decided by the stylesheet, so the right half is there before the page's
	 * scripts run. The `installed` class says the same for an old iPhone that does not answer the
	 * media query.
	 */
	.when-installed,
	.installed .unless-installed {
		display: none;
	}

	.installed .when-installed {
		display: flex;
	}

	@media (display-mode: standalone) {
		.when-installed {
			display: flex;
		}

		.unless-installed {
			display: none;
		}
	}

	.all-set {
		font-size: var(--text-lg);
		font-weight: 700;
	}

	.steps {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.steps li {
		display: flex;
		align-items: center;
		gap: var(--space-4);
	}

	.picture {
		flex: none;
		width: 3rem;
		height: 3rem;
		border-radius: 0.7rem;
	}

	svg.picture {
		fill: none;
		stroke: var(--color-accent);
		stroke-width: 2.5;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	.number {
		font-weight: 700;
	}

	.small {
		font-size: var(--text-sm);
	}

	.code {
		font-size: var(--text-xl);
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		letter-spacing: 0.12em;
		text-align: center;
		/* Selecting it with one tap is fine; reading it across is the point. */
		user-select: all;
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.code.idle,
	.outcome.idle {
		position: absolute;
	}
</style>
