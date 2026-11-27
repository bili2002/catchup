<script lang="ts">
	import { enhance } from '$app/forms';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let field = $state<HTMLInputElement>();
	let sending = $state(false);
	/** Why a post never reached the server (no signal). A refused code's reason is in `form`. */
	let undelivered = $state('');
	const refusal = $derived(undelivered || form?.message || '');
</script>

<svelte:head>
	<title>Welcome · Catchup</title>
</svelte:head>

<section class="stack">
	<h1 class="page-title">Find a friend who's free to talk</h1>
	<p>
		Catchup is a small private page where friends tell each other when they're free for a call. You
		join through a friend's invite link, so ask one of them to send you theirs.
	</p>
	<p class="card muted">
		Already joined? On the phone or browser you used before, open Settings → Add another device.
	</p>

	{#if !data.user}
		<!--
			Where Catchup lands when it is opened from a Home Screen and does not know its person: there
			is no address bar there to open a sign-in link in, so a code is typed instead.
		-->
		<form
			class="card stack"
			method="POST"
			action="?/code"
			aria-labelledby="code-heading"
			use:enhance={enhanceInPlace({
				onfailure: (message) => (undelivered = message),
				onsending: (now) => (sending = now),
				unchanged: "you aren't signed in yet",
				ondone: (result) => {
					if (result.type === 'failure') field?.focus();
				}
			})}
		>
			<h2 id="code-heading">Have a sign-in code?</h2>
			<p class="muted">
				Just put Catchup on your Home Screen? Go back to the browser where you're signed in, open
				Settings → Install Catchup, and tap "Show a sign-in code". Then type it here.
			</p>
			<div class="field">
				<label for="code">Sign-in code</label>
				<input
					bind:this={field}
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
					value={form?.typed ?? ''}
					aria-invalid={form?.message ? 'true' : undefined}
					aria-describedby="code-refusal"
				/>
				<!-- Always in the page, so that screen readers announce its text when it changes. -->
				<p class="error-text refusal" class:idle={!refusal} id="code-refusal" role="status">
					{refusal}
				</p>
			</div>
			<button class="btn btn-primary btn-block" type="submit" disabled={sending}>Sign in</button>
		</form>
	{/if}
</section>

<style>
	h2 {
		font-size: var(--text-lg);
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
