<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { platformOf, type Platform } from '#lib/platform.ts';
	import {
		lastDeliveredText,
		refreshSubscription,
		runTest,
		screenFor,
		setSwitch,
		thisBrowser,
		turnOff,
		turnOn,
		type DeviceOn,
		type PushBrowser,
		type PushScreen,
		type TestReport
	} from '#lib/push/client.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// What this device can do is only known once the page's scripts have looked. Nothing here
	// asks the browser for permission: that happens in `on`, from the tap on the button.
	let browser: PushBrowser | undefined;
	let looked = $state<PushScreen | 'checking' | 'unknown'>('checking');
	const screen = $derived(data.publicKey ? looked : 'not-configured');
	/** Why the device's state could not be worked out, when `looked` is `unknown`. */
	let unknownWhy = $state('');
	/** This device's subscription, while notifications are on here. */
	let device = $state<DeviceOn | null>(null);

	// The server guessed from the User-Agent; the browser knows better (an iPad calls itself a Mac).
	let detected = $state<Platform | null>(null);
	const platform = $derived(detected ?? data.platform);

	/** A tap is being dealt with: the buttons and switches wait. */
	let busy = $state(false);
	let testing = $state(false);
	/** What the last tap did, or why it did nothing. */
	let said = $state('');
	let failed = $state(false);
	let test = $state<TestReport | null>(null);

	const delivered = $derived(
		device ? lastDeliveredText(device.state.lastSuccessAt, data.tz, Date.now()) : ''
	);

	function say(text: string, isFailure = false): void {
		said = text;
		failed = isFailure;
	}

	// A tap swaps the card it was made on for another. Focus then goes to what took its place,
	// or a keyboard or a screen reader is left at the top of the page.
	let onHeading = $state<HTMLElement>();
	let onButton = $state<HTMLElement>();
	let blockedLead = $state<HTMLElement>();

	async function focusOn(target: () => HTMLElement | undefined): Promise<void> {
		await tick();
		target()?.focus();
	}

	async function look(): Promise<void> {
		if (!browser || !data.publicKey) return;
		const support = browser.support();
		const permission = support === 'ready' ? browser.permission() : 'default';
		const refreshed =
			support === 'ready' && permission !== 'denied'
				? await refreshSubscription(browser, data.publicKey)
				: null;
		device = refreshed?.kind === 'on' ? refreshed.value : null;
		if (refreshed?.kind === 'unknown') {
			unknownWhy = refreshed.message;
			looked = 'unknown';
			return;
		}
		looked = screenFor({ configured: true, support, permission, subscribed: device !== null });
	}

	onMount(() => {
		browser = thisBrowser();
		detected = platformOf(navigator.userAgent, navigator.maxTouchPoints);
		void look();
		// Coming back from the phone's settings, where notifications may just have been allowed.
		const onVisible = () => {
			if (document.visibilityState === 'visible' && !busy && !testing) void look();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => document.removeEventListener('visibilitychange', onVisible);
	});

	// The browser's question must come straight from the tap: `turnOn` asks before it awaits
	// anything, so nothing may be awaited here before it either.
	async function on(): Promise<void> {
		if (busy || !browser || !data.publicKey || !data.user) return;
		busy = true;
		say('');
		test = null;
		const turned = await turnOn(browser, data.publicKey, data.user.id);
		busy = false;
		if (turned.ok) {
			device = turned.value;
			looked = 'on';
			say('Notifications are on for this device.');
			await focusOn(() => onHeading);
		} else if (turned.code === 'denied') {
			looked = 'denied';
			await focusOn(() => blockedLead);
		} else {
			say(`${turned.message}.`, true);
		}
	}

	async function off(): Promise<void> {
		if (busy || testing || !browser) return;
		busy = true;
		say('');
		// Their own choice: slot pages stop offering notifications on this device (`couldTurnOn`).
		const turned = await turnOff(browser, data.user?.id);
		busy = false;
		if (!turned.ok) {
			say(`${turned.message}.`, true);
			return;
		}
		device = null;
		test = null;
		looked = 'off';
		say('Notifications are off for this device.');
		await focusOn(() => onButton);
	}

	async function flip(
		name: 'notifyNewSlots' | 'notifyActivity',
		input: HTMLInputElement
	): Promise<void> {
		const wanted = input.checked;
		if (busy || !browser || !device) {
			// Still saving the last tap: this one is not taken, and the switch must not look as if.
			input.checked = !wanted;
			return;
		}
		busy = true;
		say('');
		const changed = await setSwitch(browser, device.endpoint, name, wanted);
		busy = false;
		if (changed.ok) {
			device = { ...device, state: changed.value };
			return;
		}
		input.checked = !wanted;
		say(`${changed.message}, so that switch was not changed.`, true);
		// The server no longer has this device: find out what is true now.
		if (changed.code === 'not_subscribed') void look();
	}

	async function sendTest(): Promise<void> {
		if (busy || testing || !browser || !device) return;
		testing = true;
		say('');
		test = { text: 'Asking the push service…', failed: false };
		const answer = await runTest(browser, device.endpoint, (report) => (test = report));
		testing = false;
		if (!answer.ok) {
			if (answer.code === 'not_subscribed') void look();
			return;
		}
		if (answer.value.ok) {
			const lastSuccessAt = answer.value.lastSuccessAt ?? device.state.lastSuccessAt;
			device = { ...device, state: { ...device.state, lastSuccessAt } };
		} else if (answer.value.removed) {
			// The push service no longer knows this subscription and the server has deleted it:
			// drop it here too, so that "Turn on" makes a fresh one. Nobody chose this, so it is
			// not remembered as a choice.
			await turnOff(browser);
			device = null;
			looked = 'off';
			await focusOn(() => onButton);
		}
	}
</script>

<svelte:head>
	<title>Notifications · Catchup</title>
</svelte:head>

<section class="stack">
	<h1 class="page-title">Notifications</h1>
	<p>
		Hear at once when a friend is free, and when someone takes your slot or has to drop out. Nothing
		is sent to a device until you turn it on there.
	</p>

	{#if screen === 'not-configured'}
		<p class="card">
			Notifications aren't set up on this server yet. Everything else in Catchup works as usual.
		</p>
	{:else if screen === 'checking'}
		<p class="muted">Checking this device…</p>
	{:else if screen === 'needs-install'}
		<div class="card stack">
			<p>
				On an iPhone or iPad, notifications work only once Catchup is on your Home Screen. Install
				it, open it from there, and turn them on in Settings.
			</p>
			<p><a class="btn btn-primary" href={resolve('/settings/install')}>How to install</a></p>
		</div>
	{:else if screen === 'old-ios'}
		<p class="card">
			This device can't show Catchup's notifications: on an iPhone or iPad they need iOS 16.4 or
			later. Update it in the Settings app (General → Software Update), then come back here.
		</p>
	{:else if screen === 'insecure'}
		<p class="card">
			Notifications need a secure address (https), and this page was opened over plain http.
		</p>
	{:else if screen === 'unsupported'}
		<div class="card stack">
			<p>
				This browser can't show notifications. Catchup installed from Chrome, Edge, Firefox or
				Safari can.
			</p>
			<p><a class="btn" href={resolve('/settings/install')}>How to install</a></p>
		</div>
	{:else if screen === 'denied'}
		<div class="card stack">
			<p tabindex="-1" bind:this={blockedLead}>
				Notifications are blocked for Catchup on this device, and it won't be asked about again
				here.
			</p>
			<p>
				{#if platform === 'ios'}
					To allow them, open the Settings app, then Notifications → Catchup → Allow Notifications.
				{:else if platform === 'android'}
					To allow them, tap the icon at the left of the address bar, then Permissions →
					Notifications. If Catchup is installed, press and hold its icon instead, then App info →
					Notifications.
				{:else}
					To allow them, click the icon at the left of the address bar and set Notifications to
					Allow.
				{/if}
			</p>
			<p class="muted small">This screen looks again when you come back to it.</p>
		</div>
	{:else if screen === 'unknown'}
		<div class="card stack">
			<p class="error-text">Couldn't check notifications on this device: {unknownWhy}.</p>
			<p><button class="btn" type="button" onclick={look}>Try again</button></p>
		</div>
	{:else if screen === 'off'}
		<div class="card stack">
			<!--
				Never `disabled`, here or below: that takes focus away from the control just used.
				While a tap is being dealt with a control says so and ignores further taps.
			-->
			<button
				class="btn btn-primary btn-block"
				type="button"
				aria-disabled={busy}
				bind:this={onButton}
				onclick={on}
			>
				Turn on notifications
			</button>
			<p class="muted small">
				Your device will ask whether Catchup may send them. You can switch them off here at any
				time.
			</p>
		</div>
	{:else if device}
		<div class="card stack">
			<h2 tabindex="-1" bind:this={onHeading}>On for this device</h2>
			<label class="switch">
				<span>A friend is free</span>
				<input
					type="checkbox"
					role="switch"
					checked={device.state.notifyNewSlots}
					aria-disabled={busy}
					onchange={(event) => flip('notifyNewSlots', event.currentTarget)}
				/>
			</label>
			<label class="switch">
				<span>Activity on my slots and claims</span>
				<input
					type="checkbox"
					role="switch"
					checked={device.state.notifyActivity}
					aria-disabled={busy}
					onchange={(event) => flip('notifyActivity', event.currentTarget)}
				/>
			</label>
			<p class="muted small">{delivered}</p>
		</div>

		<div class="card stack">
			<button class="btn" type="button" aria-disabled={busy || testing} onclick={sendTest}>
				Send a test notification
			</button>
			<button class="btn btn-quiet" type="button" aria-disabled={busy || testing} onclick={off}>
				Turn off on this device
			</button>
		</div>
	{/if}

	<!-- Both always in the page, so that screen readers announce their text when it changes. -->
	<p class="outcome" class:idle={!test} class:error-text={!!test?.failed} role="status">
		{test?.text ?? ''}
	</p>
	<p class="outcome" class:idle={!said} class:error-text={failed} role="status">{said}</p>

	<p><a class="btn" href={resolve('/settings')}>Back to Settings</a></p>
</section>

<style>
	h2 {
		font-size: var(--text-lg);
	}

	.small {
		font-size: var(--text-sm);
	}

	/* A host name or a push service's reason has no spaces to break at. */
	.outcome {
		overflow-wrap: anywhere;
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.outcome.idle {
		position: absolute;
	}

	.switch {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		min-height: var(--tap);
		font-weight: 600;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	.switch input {
		position: relative;
		flex: none;
		width: 3.25rem;
		height: 2rem;
		margin: 0;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-pill);
		background: var(--color-border);
		appearance: none;
		cursor: pointer;
	}

	.switch input::before {
		position: absolute;
		top: 50%;
		left: 0.2rem;
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 50%;
		/* Told from its track in light and in dark, off and on. */
		background: var(--color-muted);
		content: '';
		transform: translateY(-50%);
	}

	.switch input:checked {
		border-color: var(--color-accent);
		background: var(--color-accent);
	}

	.switch input:checked::before {
		left: auto;
		right: 0.2rem;
		background: var(--color-on-accent);
	}

	/* Busy, not gone: the same look as a disabled button, with focus left where it is. */
	.switch input[aria-disabled='true'],
	.btn[aria-disabled='true'] {
		opacity: 0.5;
		cursor: default;
	}

	/* Focus is put here by script after a tap, to be read out; it is not a control. */
	[tabindex='-1']:focus {
		outline: none;
	}

	.switch input:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
</style>
