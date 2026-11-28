<script lang="ts">
	import { untrack } from 'svelte';
	import { browser } from '$app/env';
	import { enhance, type ActionResult } from '$app/forms';
	import { resolve } from '$app/paths';
	import PasswordField from '#lib/components/PasswordField.svelte';
	import SubmitButton from '#lib/components/SubmitButton.svelte';
	import UsernameField from '#lib/components/UsernameField.svelte';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// Where to go once signed in. A refusal is shown at the action's address, which has no
	// `?next=` for the load to read: the refusal brings it back.
	const next = $derived(form?.next ?? data.next);

	// The page has two forms and one `form`, which holds the answer to whichever was answered
	// last: a refused code comes back with `typed`, a refused username and password with
	// `username`. So each form's reason is the page's own, taken from that form's own answer (and,
	// on a page drawn without scripts, from `form`): with both forms on their way, the second
	// answer must not take the first one's reason from under its form.
	let signInRefusal = $state(untrack(() => (form && form.typed === undefined ? form.message : '')));
	let codeRefusal = $state(untrack(() => (form?.typed !== undefined ? form.message : '')));

	/** Why a form was refused, from the answer to its own post. */
	function reasonIn(result: ActionResult): string {
		const reason: unknown = result.type === 'failure' ? result.data?.message : undefined;
		return typeof reason === 'string' ? reason : '';
	}

	let passwordField = $state<HTMLInputElement>();
	let signingIn = $state(false);
	/** Why a post never reached the server (no signal). */
	let signInUndelivered = $state('');
	const signInStatus = $derived(signInUndelivered || signInRefusal);

	// Whether the code's part is open, and the code typed in it, are the page's own from the first
	// drawing on (which, without scripts, is of a refused code: open, with the code as typed).
	// Were they attributes following `form`, they would be written again as soon as either form
	// is sent: the part would shut on its own reason, and the code would be gone. A part opened
	// before the scripts started is found open, and starts that way: what is bound to it is
	// written over it when they start, and would shut it over the code being typed.
	let codeOpen = $state(
		untrack(() => form?.typed !== undefined) ||
			(browser && document.querySelector<HTMLDetailsElement>('#code-part')?.open === true)
	);
	let code = $state(untrack(() => form?.typed ?? ''));
	let codeField = $state<HTMLInputElement>();
	let sendingCode = $state(false);
	let codeUndelivered = $state('');
	const codeStatus = $derived(codeUndelivered || codeRefusal);
</script>

<svelte:head>
	<title>Sign in · Catchup</title>
</svelte:head>

<section class="stack">
	<h1 class="page-title">Sign in</h1>

	<form
		class="stack"
		method="POST"
		action="?/signIn"
		use:enhance={enhanceInPlace({
			onfailure: (message) => (signInUndelivered = message),
			onsending: (now) => (signingIn = now),
			unchanged: "you aren't signed in yet",
			ondone: (result) => {
				if (result.type !== 'failure') return;
				signInRefusal = reasonIn(result);
				passwordField?.focus();
			}
		})}
	>
		<input type="hidden" name="next" value={next} />
		<UsernameField value={form?.username ?? ''} />
		<PasswordField
			bind:field={passwordField}
			id="password"
			label="Password"
			autocomplete="current-password"
		/>
		<SubmitButton sending={signingIn} primary block>Sign in</SubmitButton>
		<!-- Always in the page, so that screen readers announce its text when it changes. -->
		<p class="error-text refusal" class:idle={!signInStatus} id="sign-in-refusal" role="status">
			{signInStatus}
		</p>
	</form>

	<p class="muted">Forgot? Ask the friend who invited you for your username or a reset link.</p>

	<!--
		The other way in: a code shown where the person is signed in already, for an app on a Home
		Screen that has no address bar to open a sign-in link in. Drawn open after a refused code, so
		that the reason is seen without scripts too.
	-->
	<details class="card" id="code-part" bind:open={codeOpen}>
		<summary>Have a sign-in code?</summary>
		<form
			class="stack"
			method="POST"
			action="?/code"
			use:enhance={enhanceInPlace({
				onfailure: (message) => (codeUndelivered = message),
				onsending: (now) => (sendingCode = now),
				unchanged: "you aren't signed in yet",
				ondone: (result) => {
					if (result.type !== 'failure') return;
					codeRefusal = reasonIn(result);
					codeOpen = true;
					codeField?.focus();
				}
			})}
		>
			<input type="hidden" name="next" value={next} />
			<p class="muted">Get one in Settings → Install Catchup, where you're signed in.</p>
			<div class="field">
				<label for="code">Sign-in code</label>
				<input
					bind:this={codeField}
					id="code"
					name="code"
					class="code"
					required
					maxlength="20"
					autocomplete="off"
					autocapitalize="characters"
					autocorrect="off"
					spellcheck="false"
					placeholder="ABCD EFGH"
					bind:value={code}
					aria-invalid={codeRefusal ? 'true' : undefined}
					aria-describedby="code-refusal"
				/>
				<!-- Always in the page, so that screen readers announce its text when it changes. -->
				<p class="error-text refusal" class:idle={!codeStatus} id="code-refusal" role="status">
					{codeStatus}
				</p>
			</div>
			<SubmitButton sending={sendingCode} block>Sign in with code</SubmitButton>
		</form>
	</details>

	<p>
		<a
			class="roomy"
			href="{resolve('/join')}{next === '/' ? '' : `?next=${encodeURIComponent(next)}`}"
		>
			Create an account
		</a>
	</p>
</section>

<style>
	/* A link with room around it for a thumb. */
	.roomy {
		display: inline-block;
		margin-block: calc(-1 * var(--space-3));
		padding-block: var(--space-3);
		font-weight: 600;
	}

	summary {
		display: flex;
		align-items: center;
		min-height: var(--tap);
		margin-block: calc(-1 * var(--space-2));
		color: var(--color-accent);
		font-weight: 600;
		cursor: pointer;
		list-style: none;
		-webkit-tap-highlight-color: transparent;
	}

	summary::-webkit-details-marker {
		display: none;
	}

	details[open] > summary {
		margin-bottom: var(--space-2);
	}

	.code {
		font-size: var(--text-lg);
		font-variant-numeric: tabular-nums;
		letter-spacing: 0.12em;
		text-transform: uppercase;
	}

	.code::placeholder {
		opacity: 0.45;
	}

	/* An empty line stays in the page for screen readers but out of the column's spacing. */
	.refusal.idle {
		position: absolute;
	}
</style>
