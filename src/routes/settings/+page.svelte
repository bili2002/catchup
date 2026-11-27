<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import ShareButton from '#lib/components/ShareButton.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// A refused field shows what was typed, with its reason; the others show what is stored.
	const shown = $derived({ ...data.profile, ...form?.typed });
	const errors = $derived(form?.errors ?? {});
	const saveStatus = $derived(
		form?.saved
			? 'Saved.'
			: form?.errors
				? 'Not everything was saved: check the marked field. The rest is saved.'
				: ''
	);

	// With scripts running, a new sign-in link is kept here and not in `form`: making one then
	// leaves the fields above (and a refused one's reason) alone, and saving them leaves the link
	// on screen. Without scripts the link arrives in `form`.
	let madeDeviceUrl = $state<string | null>(null);
	const deviceUrl = $derived(madeDeviceUrl ?? form?.deviceUrl ?? null);
</script>

<svelte:head>
	<title>Settings · Catchup</title>
</svelte:head>

<section class="stack">
	<h1 class="page-title">Settings</h1>

	<!--
		`reset: false` keeps what was typed in the fields; `refreshAll` reloads the page's data even
		when a field was refused, because the other fields were still saved.
	-->
	<form
		class="card stack"
		method="POST"
		action="?/profile"
		use:enhance={() =>
			({ update }) =>
				update({ reset: false, refreshAll: true })}
	>
		<h2>About you</h2>

		<div class="field">
			<label for="displayName">Name</label>
			<input
				id="displayName"
				name="displayName"
				required
				autocomplete="given-name"
				autocapitalize="words"
				value={shown.displayName}
				aria-invalid={errors.displayName ? 'true' : undefined}
				aria-describedby={errors.displayName ? 'displayName-error' : undefined}
			/>
			{#if errors.displayName}
				<p class="error-text" id="displayName-error">{errors.displayName}</p>
			{/if}
		</div>

		<div class="field">
			<label for="phone">Phone number</label>
			<input
				id="phone"
				name="phone"
				type="tel"
				autocomplete="tel"
				placeholder="+15550100"
				value={shown.phone}
				aria-invalid={errors.phone ? 'true' : undefined}
				aria-describedby={errors.phone ? 'phone-error phone-hint' : 'phone-hint'}
			/>
			{#if errors.phone}
				<p class="error-text" id="phone-error">{errors.phone}</p>
			{/if}
			<p class="muted hint" id="phone-hint">Only the friend who claims your slot sees this.</p>
		</div>

		<div class="field">
			<label for="reachNote">How to reach me</label>
			<input
				id="reachNote"
				name="reachNote"
				autocomplete="off"
				placeholder="WhatsApp is best"
				value={shown.reachNote}
				aria-invalid={errors.reachNote ? 'true' : undefined}
				aria-describedby={errors.reachNote ? 'reachNote-error reachNote-hint' : 'reachNote-hint'}
			/>
			{#if errors.reachNote}
				<p class="error-text" id="reachNote-error">{errors.reachNote}</p>
			{/if}
			<p class="muted hint" id="reachNote-hint">
				A short note, up to {data.reachNoteMaxLength} characters, shown with your phone number.
			</p>
		</div>

		<button class="btn btn-primary btn-block" type="submit">Save</button>
		<!-- Always in the page, so that screen readers announce its text when it changes. -->
		<p class="status" class:idle={!saveStatus} class:error-text={!!form?.errors} role="status">
			{saveStatus}
		</p>
	</form>

	<section class="card stack" aria-labelledby="install-heading">
		<h2 id="install-heading">Install Catchup</h2>
		<p class="muted">Put Catchup on your Home Screen, so it opens like an app.</p>
		<p><a class="btn" href={resolve('/settings/install')}>How to install</a></p>
	</section>

	<section class="card stack" aria-labelledby="notifications-heading">
		<h2 id="notifications-heading">Notifications</h2>
		<p class="muted">Hear at once when a friend is free or someone takes your slot.</p>
		<p><a class="btn" href={resolve('/settings/notifications')}>Set up notifications</a></p>
	</section>

	<section class="card stack" aria-labelledby="device-heading">
		<h2 id="device-heading">Add another device</h2>
		<p class="muted">
			Make a link, then open it on your other phone or browser to sign in there as you.
		</p>
		{#if deviceUrl}
			<div class="field">
				<label for="deviceUrl">Your sign-in link</label>
				<input
					id="deviceUrl"
					readonly
					value={deviceUrl}
					onfocus={(event) => event.currentTarget.select()}
				/>
				<p class="muted hint">
					It works once and for 15 minutes. Anyone who opens it is signed in as you, so send it only
					to yourself.
				</p>
			</div>
			<ShareButton text="" url={deviceUrl} label="Copy link" copyOnly primary />
		{/if}
		<form
			method="POST"
			action="?/addDevice"
			use:enhance={() =>
				async ({ result, update }) => {
					if (result.type === 'success' && typeof result.data?.deviceUrl === 'string') {
						madeDeviceUrl = result.data.deviceUrl;
					} else {
						await update();
					}
				}}
		>
			<button class="btn" type="submit">
				{deviceUrl ? 'Make another link' : 'Make a sign-in link'}
			</button>
		</form>
	</section>

	<section class="card stack" aria-labelledby="signout-heading">
		<h2 id="signout-heading">This device</h2>
		<ConfirmDetails
			label="Sign out of this device"
			action="?/signOut"
			confirmLabel="Sign out"
			button
		>
			To get back in you'll need a sign-in link from another device where you're signed in. If this
			is your only one, add another device first: there is no password to fall back on.
		</ConfirmDetails>
	</section>
</section>

<style>
	h2 {
		font-size: var(--text-lg);
	}

	.hint {
		font-size: var(--text-sm);
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.status.idle {
		position: absolute;
	}
</style>
