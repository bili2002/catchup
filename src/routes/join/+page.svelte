<script lang="ts">
	import type {} from 'altcha/types/svelte';
	import { onMount } from 'svelte';
	import { enhance, type ActionResult } from '$app/forms';
	import { resolve } from '$app/paths';
	import JoinFields from '#lib/components/JoinFields.svelte';
	import SubmitButton from '#lib/components/SubmitButton.svelte';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import { PROOF_FIELD, PROOF_REFUSAL, SIGN_UP_LIMIT_MESSAGE } from '#lib/sign-up.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// Where to go once signed up. A refusal is shown at the action's address, which has no
	// `?next=` for the load to read: the refusal brings it back.
	const next = $derived(form?.next ?? data.next);
	const signInQuery = $derived(next === '/' ? '' : `?next=${encodeURIComponent(next)}`);

	// A refusal is about one field, and shown under it, or about none (the bot check, a limit, a
	// busy server), and shown in the status line with a post that never reached the server.
	const fault = $derived(form?.field ?? null);
	let undelivered = $state('');
	const status = $derived(undelivered || (form && !form.field ? form.message : ''));

	let sending = $state(false);
	let fields = $state<{ focus(field: 'name' | 'username' | 'password'): void }>();

	// The bot check (ALTCHA): a small proof of work the browser does, on this server's challenge
	// (`/join/challenge`), from the moment a field is focused. It is loaded from this app's own
	// bundle, by this page only, once scripts run: without scripts nobody signs up here (invite
	// links need none).
	type Widget = HTMLElement & {
		getState(): string;
		verify(): Promise<{ payload: string } | null>;
		reset(): void;
	};
	let widget = $state<Widget>();
	let loaded: Promise<unknown> | null = null;
	/** The answer the widget last arrived at, while it holds. */
	let answer: string | null = null;

	// Plain words, should the widget ever show any (it is invisible, and its answer is checked
	// on the server, whose refusal is what a person reads).
	const WIDGET_WORDS = {
		label: 'Not a robot',
		verifying: 'Checking…',
		verified: 'Checked',
		error: 'Check failed. Try again.',
		expired: 'Expired. Try again.',
		waitAlert: 'Checking… wait a moment.',
		verificationRequired: 'Not checked yet.',
		footer: ''
	};

	onMount(() => {
		loaded = import('altcha').then(() => {
			globalThis.$altcha.i18n.set('en', { ...globalThis.$altcha.i18n.get('en'), ...WIDGET_WORDS });
		});
	});

	function onstatechange(event: CustomEvent<{ payload?: string; state: string }>): void {
		answer = event.detail.state === 'verified' ? (event.detail.payload ?? null) : null;
	}

	/** Resolves once a check under way has ended: its answer, or null. */
	function settled(on: Widget): Promise<string | null> {
		return new Promise((done) => {
			const listen = (event: Event) => {
				const { state, payload } = (event as CustomEvent<{ payload?: string; state: string }>)
					.detail;
				if (state === 'verifying') return;
				on.removeEventListener('statechange', listen);
				done(state === 'verified' ? (payload ?? null) : null);
			};
			on.addEventListener('statechange', listen);
		});
	}

	/**
	 * Before the post is sent: the widget's answer goes with it, waited for when the check is
	 * still under way and started when it has not been (or has expired, or failed). No answer: the
	 * post is not sent, and the status line says so.
	 */
	async function withProof(formData: FormData): Promise<string | null> {
		try {
			await loaded;
		} catch {
			return PROOF_REFUSAL;
		}
		const on = widget;
		if (!loaded || !on) return PROOF_REFUSAL;
		let payload = on.getState() === 'verified' ? answer : null;
		if (!payload && on.getState() === 'verifying') payload = await settled(on);
		if (!payload) payload = (await on.verify())?.payload ?? null;
		if (!payload) return PROOF_REFUSAL;
		formData.set(PROOF_FIELD, payload);
		return null;
	}

	/**
	 * After a refused post made with scripts: the answer it carried is used up, so the widget
	 * starts again; focus goes to the field the reason is under.
	 */
	function afterAnswer(result: ActionResult): void {
		if (result.type !== 'failure') return;
		answer = null;
		widget?.reset();
		if (fault) fields?.focus(fault);
	}
</script>

<svelte:head>
	<title>Join · Catchup</title>
</svelte:head>

<section class="stack">
	<h1 class="page-title">Create an account</h1>
	{#if !data.open}
		<p class="error-text" role="status">{SIGN_UP_LIMIT_MESSAGE}</p>
	{:else}
		<noscript><p class="error-text">Creating an account needs JavaScript.</p></noscript>
		<!--
			`novalidate`: while the widget is working, it holds a hidden required checkbox of its own,
			and the browser would refuse a tap on Join over a control nobody can see. With it, a tap
			made meanwhile waits for the answer (`withProof`), and the reason for an empty field comes
			from the server, under that field.
		-->
		<form
			class="stack"
			method="POST"
			action="?/signUp"
			novalidate
			use:enhance={enhanceInPlace({
				onfailure: (message) => (undelivered = message),
				onsending: (now) => (sending = now),
				unchanged: "you haven't joined yet",
				prepare: withProof,
				ondone: afterAnswer
			})}
		>
			<input type="hidden" name="next" value={next} />
			<JoinFields bind:this={fields} answer={form} {signInQuery} />
			<altcha-widget
				bind:this={widget}
				challenge="/join/challenge"
				auto="onfocus"
				display="invisible"
				name={PROOF_FIELD}
				language="en"
				configuration={JSON.stringify({
					hideLogo: true,
					hideFooter: true,
					humanInteractionSignature: false
				})}
				{onstatechange}
			></altcha-widget>
			<SubmitButton {sending} primary block>Join</SubmitButton>
			<!-- Always in the page, so that screen readers announce its text when it changes. -->
			<p class="error-text status" class:idle={!status} role="status">{status}</p>
		</form>
	{/if}
	<p class="card muted">
		Already joined? <a class="roomy" href="{resolve('/welcome')}{signInQuery}">Sign in</a>
	</p>
</section>

<style>
	/* A link in a sentence, with room around it for a thumb. */
	.roomy {
		display: inline-block;
		margin-block: calc(-1 * var(--space-3));
		padding-block: var(--space-3);
		font-weight: 600;
	}

	/* The bot check draws nothing (it is invisible): out of the column's spacing. */
	altcha-widget {
		position: absolute;
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.status.idle {
		position: absolute;
	}
</style>
