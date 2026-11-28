<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { ACCENTS } from '#lib/accent.ts';
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import PasswordField from '#lib/components/PasswordField.svelte';
	import ShareButton from '#lib/components/ShareButton.svelte';
	import SubmitButton from '#lib/components/SubmitButton.svelte';
	import UsernameField from '#lib/components/UsernameField.svelte';
	import { enhanceInPlace, undeliveredMessage } from '#lib/enhance-in-place.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// A refused field shows what was typed, with its reason; the others show what is stored. Each
	// is a text of its own: when the page's data is reloaded and the text is the same (a colour was
	// picked), the field is not written again, and something typed in it and not yet saved stays.
	const shownName = $derived(form?.typed?.displayName ?? data.profile.displayName);
	const shownPhone = $derived(form?.typed?.phone ?? data.profile.phone);
	// Everything the fields of "About you" are drawn from is worked out here, never read from
	// `form` in the markup, and stays the very same value while it has not changed (one object
	// for "no errors", not a new one each time): the page has five forms and one `form`, and the
	// answer to another of them must not make the page write these fields again, over a name
	// typed and not yet saved.
	const NO_ERRORS: Partial<Record<'displayName' | 'phone', string>> = {};
	const errors = $derived(form?.errors ?? NO_ERRORS);
	const saveRefused = $derived(!!form?.errors);
	const saveStatus = $derived(
		form?.saved
			? 'Saved.'
			: form?.errors
				? 'Not everything was saved: check the marked field. The rest is saved.'
				: ''
	);

	// Choosing a username and password (for somebody who has none): a refusal is about one field,
	// and shown under it, or about none, and shown in the form's status line.
	let heading = $state<HTMLHeadingElement>();
	let newUsernameField = $state<HTMLInputElement>();
	let newPasswordField = $state<HTMLInputElement>();
	let savingCredentials = $state(false);
	let credentialsUndelivered = $state('');
	const credentialsFault = $derived(form?.credentials?.field ?? null);
	const credentialsStatus = $derived(
		credentialsUndelivered ||
			(form?.credentials && !form.credentials.field ? form.credentials.message : '')
	);

	// What is said under the heading about the username and password: that they were saved, or
	// why a second try was refused when the form is no longer there to say it (somebody who chose
	// them in another tab, or sent the form again).
	const credentialsNotice = $derived(
		form?.credentialsSaved
			? 'Saved.'
			: data.username !== null && form?.credentials
				? form.credentials.message
				: ''
	);

	// Changing the password. Whether its fields are open is the page's own from the first drawing
	// on (which, without scripts, is of a refusal: open, so that the reason is seen). Were it an
	// attribute following `form`, it would be written again whenever any form here is sent, and
	// shut the fields while their own post is on its way. With scripts it closes once the
	// password has been changed, and focus goes to what opens it again.
	let passwordOpen = $state(untrack(() => !!form?.password));
	let passwordOpener = $state<HTMLElement>();
	let currentField = $state<HTMLInputElement>();
	let nextField = $state<HTMLInputElement>();
	let changingPassword = $state(false);
	let passwordUndelivered = $state('');
	const passwordFault = $derived(form?.password?.field ?? null);
	const passwordStatus = $derived(
		passwordUndelivered ||
			(form?.passwordChanged
				? 'Password changed.'
				: form?.password && !form.password.field
					? form.password.message
					: '')
	);

	// With scripts running, a new sign-in link is kept here and not in `form`: making one then
	// leaves the fields above (and a refused one's reason) alone, and saving them leaves the link
	// on screen. Without scripts the link arrives in `form`.
	let madeDeviceUrl = $state<string | null>(null);
	const deviceUrl = $derived(madeDeviceUrl ?? form?.deviceUrl ?? null);

	/** Why the last tap on a colour changed nothing, when it never reached the server. */
	let colourUndelivered = $state('');
	const colourStatus = $derived(colourUndelivered || form?.colourError || '');

	// The action answers a pick with a redirect back to this page. With scripts running that is
	// not followed: the page is already here, so its data is reloaded (the layout's `accent`) and
	// nothing else. The page does not jump to its top, and `form` is left alone, so a refused field
	// above keeps what was typed and its reason. A tap with no signal keeps the page and says so.
	const pickColour: SubmitFunction = () => {
		colourUndelivered = '';
		return async ({ result, update }) => {
			if (result.type === 'redirect') await refreshAll();
			else if (result.type === 'error' && result.status === undefined) {
				colourUndelivered = undeliveredMessage(
					result.error,
					navigator.onLine,
					'the colour was not changed'
				);
			} else await update();
		};
	};
</script>

<svelte:head>
	<title>Settings · Catchup</title>
</svelte:head>

<!--
	A snippet, so that it is redrawn by itself: a change of its text must not redraw the fields of
	"About you" beside it. Always in the page, so that screen readers announce its text.
-->
{#snippet credentialsNoticeLine()}
	<p
		class="status"
		class:idle={!credentialsNotice}
		class:error-text={!form?.credentialsSaved}
		role="status"
	>
		{credentialsNotice}
	</p>
{/snippet}

<section class="stack">
	<h1 class="page-title" tabindex="-1" bind:this={heading}>Settings</h1>
	{@render credentialsNoticeLine()}

	{#if data.username === null}
		<!--
			For somebody who joined before there were passwords. Once saved, the form is gone (it
			had focus: the heading takes it) and "Password" further down shows the username.
		-->
		<form
			class="card stack"
			method="POST"
			action="?/credentials"
			aria-labelledby="credentials-heading"
			use:enhance={enhanceInPlace({
				onfailure: (message) => (credentialsUndelivered = message),
				onsending: (now) => (savingCredentials = now),
				unchanged: 'nothing was saved',
				ondone: (result) => {
					if (result.type === 'success') heading?.focus();
					else if (result.type === 'failure') {
						// The refusal has been applied by now: `credentialsFault` is the new one.
						(credentialsFault === 'password' ? newPasswordField : newUsernameField)?.focus();
					}
				}
			})}
		>
			<h2 id="credentials-heading">Choose a username and password to sign in on any device</h2>
			<UsernameField
				bind:field={newUsernameField}
				value={form?.credentials?.username ?? ''}
				example
				error={credentialsFault === 'username' ? form?.credentials?.message : ''}
			/>
			<PasswordField
				bind:field={newPasswordField}
				id="password"
				label="Password"
				autocomplete="new-password"
				error={credentialsFault === 'password' ? form?.credentials?.message : ''}
			/>
			<SubmitButton sending={savingCredentials} primary block>
				Set username and password
			</SubmitButton>
			<p class="error-text status" class:idle={!credentialsStatus} role="status">
				{credentialsStatus}
			</p>
		</form>
	{/if}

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
				autocomplete="name"
				autocapitalize="words"
				value={shownName}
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
				value={shownPhone}
				aria-invalid={errors.phone ? 'true' : undefined}
				aria-describedby={errors.phone ? 'phone-error phone-hint' : 'phone-hint'}
			/>
			{#if errors.phone}
				<p class="error-text" id="phone-error">{errors.phone}</p>
			{/if}
			<p class="muted hint" id="phone-hint">Your friends can quickly call you on WhatsApp.</p>
		</div>

		<button class="btn btn-primary btn-block" type="submit">Save</button>
		<!-- Always in the page, so that screen readers announce its text when it changes. -->
		<p class="status" class:idle={!saveStatus} class:error-text={saveRefused} role="status">
			{saveStatus}
		</p>
	</form>

	<!--
		The colour of buttons and links on this device (see `#lib/accent.ts`). Each swatch is a
		submit button, so a tap works before the page's scripts have loaded: the answer leads back
		to this page, in the new colour.
	-->
	<section class="card stack" aria-labelledby="colour-heading">
		<h2 id="colour-heading">Colour</h2>
		<form class="swatches" method="POST" action="?/colour" use:enhance={pickColour}>
			{#each ACCENTS as preset (preset.id)}
				<button
					class="swatch"
					type="submit"
					name="accent"
					value={preset.id}
					aria-label={preset.label}
					aria-pressed={preset.id === data.accent}
					style:--swatch-light={preset.light.accent}
					style:--swatch-dark={preset.dark.accent}
				></button>
			{/each}
		</form>
		<!-- Always in the page, so that screen readers announce its text when it changes. -->
		<p class="error-text status" class:idle={!colourStatus} role="status">{colourStatus}</p>
	</section>

	<section class="card stack" aria-labelledby="install-heading">
		<h2 id="install-heading">Install Catchup</h2>
		<p><a class="btn" href={resolve('/settings/install')}>How to install</a></p>
	</section>

	<section class="card stack" aria-labelledby="notifications-heading">
		<h2 id="notifications-heading">Notifications</h2>
		<p><a class="btn" href={resolve('/settings/notifications')}>Set up notifications</a></p>
	</section>

	{#if data.username !== null}
		<section class="card stack" aria-labelledby="password-heading">
			<h2 id="password-heading">Password</h2>
			<!--
				The username is in the form, read-only, so that the phone saves the new password
				with the right username.
			-->
			<form
				class="stack"
				method="POST"
				action="?/password"
				use:enhance={enhanceInPlace({
					onfailure: (message) => (passwordUndelivered = message),
					onsending: (now) => (changingPassword = now),
					unchanged: 'your password was not changed',
					ondone: (result) => {
						if (result.type === 'success') {
							// The button that had focus is put away with the fields.
							passwordOpen = false;
							void tick().then(() => passwordOpener?.focus());
						} else if (result.type === 'failure') {
							// The refusal has been applied by now: `passwordFault` is the new one.
							passwordOpen = true;
							(passwordFault === 'current' ? currentField : nextField)?.focus();
						}
					}
				})}
			>
				<UsernameField value={data.username} readonly />
				<details bind:open={passwordOpen}>
					<summary bind:this={passwordOpener}><span class="btn">Change password</span></summary>
					<div class="stack change">
						<PasswordField
							bind:field={currentField}
							id="current-password"
							name="current"
							label="Current password"
							autocomplete="current-password"
							error={passwordFault === 'current' ? form?.password?.message : ''}
						/>
						<PasswordField
							bind:field={nextField}
							id="new-password"
							label="New password"
							autocomplete="new-password"
							error={passwordFault === 'password' ? form?.password?.message : ''}
						/>
						<p class="muted">Signs you out on your other devices.</p>
						<SubmitButton sending={changingPassword} primary block>Change my password</SubmitButton>
					</div>
				</details>
				<p
					class="status"
					class:idle={!passwordStatus}
					class:error-text={!form?.passwordChanged}
					role="status"
				>
					{passwordStatus}
				</p>
			</form>
		</section>
	{/if}

	{#if data.people}
		<section class="card stack" aria-labelledby="people-heading">
			<h2 id="people-heading">People</h2>
			<p><a class="btn" href={resolve('/settings/people')}>Reset a password</a></p>
		</section>
	{/if}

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
			{#if data.username === null}
				Choose a username and password first, or you can't sign back in.
			{:else}
				You'll need your username and password to sign back in.
			{/if}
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

	/* Focused from a script once the form under it is gone: no ring around the page's own title. */
	h1:focus {
		outline: none;
	}

	/* The opener of "Change password": a button to look at, the row to tap. */
	summary {
		display: flex;
		min-height: var(--tap);
		cursor: pointer;
		list-style: none;
		-webkit-tap-highlight-color: transparent;
	}

	summary::-webkit-details-marker {
		display: none;
	}

	.change {
		padding-top: var(--space-4);
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.status.idle {
		position: absolute;
	}

	/* Two rows of four on a phone, where eight thumb-sized buttons do not fit side by side. */
	.swatches {
		display: grid;
		grid-template-columns: repeat(4, var(--tap));
		gap: var(--space-2);
	}

	@media (min-width: 30rem) {
		.swatches {
			grid-template-columns: repeat(8, var(--tap));
		}
	}

	/* A thumb-sized button around a smaller disc of the colour it picks. */
	.swatch {
		display: grid;
		place-items: center;
		width: var(--tap);
		height: var(--tap);
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: none;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	/* The disc is what the button is for: forced colours must not blank it. */
	.swatch::before {
		width: 2rem;
		height: 2rem;
		border-radius: 50%;
		background: var(--swatch-light);
		content: '';
		forced-color-adjust: none;
	}

	/* The colour in use: a ring around its disc. An outline, which forced colours keep. */
	.swatch[aria-pressed='true']::before {
		outline: 2px solid var(--color-text);
		outline-offset: 2px;
	}

	@media (forced-colors: active) {
		.swatch[aria-pressed='true']::before {
			outline-color: CanvasText;
		}
	}

	@media (prefers-color-scheme: dark) {
		.swatch::before {
			background: var(--swatch-dark);
		}
	}
</style>
