<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import {
		dayOptions,
		DEFAULT_LENGTH_MINUTES,
		LENGTHS,
		nextStart,
		presets,
		startOptions
	} from '#lib/presets.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	/** How often the clock times on the screen are worked out again. */
	const TICK_MS = 20_000;

	// The moment the screen's times are worked out from: the server's as the page arrives, then
	// kept moving here, so "Now · 30 min" names the minute it is tapped in. It follows the server's
	// clock (this device's, corrected by how far the two were apart), because the server's clock
	// is the one that decides what "now" is when a preset is posted.
	let ticked = $state<number | null>(null);
	let scripted = $state(false);
	onMount(() => {
		scripted = true;
		const serverAhead = data.now - Date.now();
		const tick = () => (ticked = Date.now() + serverAhead);
		const timer = setInterval(tick, TICK_MS);
		// A phone that comes back to the page after a while must not show the old times.
		document.addEventListener('visibilitychange', tick);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', tick);
		};
	});
	const now = $derived(ticked ?? data.now);

	// The server refuses a post from someone it cannot give friends a way to reach, also when this
	// page was loaded while they still had one.
	const asksContact = $derived(data.needsContact || form?.needsContact === true);
	const contact = $derived(form?.contact);

	const offered = $derived(presets(now, data.tz));
	const presetError = $derived(form?.preset);

	const days = $derived(dayOptions(now, data.tz));
	const custom = $derived(form?.custom);
	// What the person chose on this screen; until then, what a refused post sent back.
	let picked = $state<{ day?: string; start?: string }>({});
	const day = $derived.by(() => {
		const wanted = picked.day ?? custom?.values.day;
		return days.find((option) => option.value === wanted) ?? days[0];
	});
	// Past times today are left out once scripts run. Before that the list cannot follow the day
	// field, so it holds the whole day and the server refuses a time that has passed.
	const starts = $derived(startOptions(scripted ? day.firstStart : 0));
	const start = $derived.by(() => {
		const wanted = picked.start ?? custom?.values.start ?? '';
		return starts.includes(wanted) ? wanted : nextStart(now, data.tz);
	});

	// With scripts running: a second tap while a post is on its way does nothing, and a post that
	// never reached the server (no signal) leaves the screen as it is and says so in that form.
	type FormName = 'contact' | 'preset' | 'custom';
	let posting = $state(false);
	let undelivered = $state<{ form: FormName; message: string } | null>(null);
	const inPlace = (form: FormName, unchanged: string) =>
		enhanceInPlace({
			onfailure: (message) => (undelivered = { form, message }),
			onsending: (sending) => (posting = sending),
			unchanged
		});
</script>

<svelte:head>
	<title>I'm free · Catchup</title>
</svelte:head>

<!-- Always in the page, so that screen readers announce its text when it changes. -->
{#snippet undeliveredLine(form: FormName)}
	{@const message = undelivered?.form === form ? undelivered.message : ''}
	<p class="error-text status" class:idle={!message} role="status">{message}</p>
{/snippet}

<!--
	Why a slot was not posted. When one of the person's own slots is in the way, there is a link to
	it: cancelling that one is how its time is changed.
-->
{#snippet refusal(message: string, clashId?: string | null, id?: string)}
	<div class="refusal" role="alert">
		<p class="error-text" {id}>{message}</p>
		{#if clashId}
			<a class="see-slot" href={resolve('/slots/[id]', { id: clashId })}>See that slot</a>
		{/if}
	</div>
{/snippet}

<section class="stack">
	<!-- Always in the page, so that screen readers announce its text when it changes. -->
	<p class="status" class:idle={!form?.contactSaved} role="status">
		{form?.contactSaved ? "Saved. Now say when you're free." : ''}
	</p>

	{#if asksContact}
		<h1 class="page-title">How can a friend reach you?</h1>
		<p>
			When a friend takes your slot, they call or message you. Add a phone number, a short note, or
			both.
		</p>
		<form
			class="card stack"
			method="POST"
			action="?/contact"
			use:enhance={inPlace('contact', 'nothing was saved')}
		>
			<div class="field">
				<label for="phone">Phone number</label>
				<input
					id="phone"
					name="phone"
					type="tel"
					autocomplete="tel"
					placeholder="+15550100"
					value={contact?.values.phone ?? ''}
					aria-invalid={contact?.errors.phone ? 'true' : undefined}
					aria-describedby={contact?.errors.phone ? 'phone-error' : undefined}
				/>
				{#if contact?.errors.phone}
					<p class="error-text" id="phone-error">{contact.errors.phone}</p>
				{/if}
			</div>

			<div class="field">
				<label for="reachNote">How to reach me</label>
				<input
					id="reachNote"
					name="reachNote"
					autocomplete="off"
					placeholder="WhatsApp is best"
					value={contact?.values.reachNote ?? ''}
					aria-invalid={contact?.errors.reachNote ? 'true' : undefined}
					aria-describedby={contact?.errors.reachNote ? 'reachNote-error' : undefined}
				/>
				{#if contact?.errors.reachNote}
					<p class="error-text" id="reachNote-error">{contact.errors.reachNote}</p>
				{/if}
			</div>

			<p class="muted hint">Only the friend who claims your slot sees this.</p>
			{#if contact?.errors.form}
				<p class="error-text">{contact.errors.form}</p>
			{/if}
			<button class="btn btn-primary btn-block" type="submit" disabled={posting}>
				Save and continue
			</button>
			{@render undeliveredLine('contact')}
		</form>
	{:else}
		<h1 class="page-title">I'm free</h1>
		<p class="muted">One tap, and your friends see you're around for a call.</p>

		<form
			class="presets"
			method="POST"
			action="?/preset"
			use:enhance={inPlace('preset', 'nothing was posted')}
		>
			{#each offered as preset (preset.id)}
				<button
					class="btn btn-primary btn-block preset"
					type="submit"
					name="preset"
					value={preset.value}
					disabled={posting}
				>
					<span>{preset.name}</span>
					<span>{preset.time}</span>
				</button>
				{#if presetError?.id === preset.id}
					{@render refusal(presetError.message, presetError.clashId)}
				{/if}
			{/each}
			<!-- A refusal about a preset that is no longer on offer (tonight's, late in the evening). -->
			{#if presetError && !offered.some((preset) => preset.id === presetError.id)}
				{@render refusal(presetError.message)}
			{/if}
			{@render undeliveredLine('preset')}
		</form>

		<form
			class="card stack"
			method="POST"
			action="?/custom"
			use:enhance={inPlace('custom', 'nothing was posted')}
		>
			<h2>Or pick a time</h2>

			<div class="when">
				<div class="field day">
					<label for="day">Day</label>
					<select
						id="day"
						name="day"
						value={day.value}
						onchange={(event) => (picked.day = event.currentTarget.value)}
					>
						{#each days as option (option.value)}
							<option value={option.value}>{option.label}</option>
						{/each}
					</select>
				</div>

				<div class="field">
					<label for="start">Start</label>
					<select
						id="start"
						name="start"
						value={start}
						onchange={(event) => (picked.start = event.currentTarget.value)}
						aria-invalid={custom?.errors.when ? 'true' : undefined}
						aria-describedby={custom?.errors.when ? 'when-error' : undefined}
					>
						{#each starts as option (option)}
							<option value={option}>{option}</option>
						{/each}
					</select>
				</div>

				<div class="field">
					<label for="length">For</label>
					<select
						id="length"
						name="length"
						value={custom?.values.length ?? String(DEFAULT_LENGTH_MINUTES)}
						aria-invalid={custom?.errors.length ? 'true' : undefined}
						aria-describedby={custom?.errors.length ? 'length-error' : undefined}
					>
						{#each LENGTHS as length (length.minutes)}
							<option value={String(length.minutes)}>{length.label}</option>
						{/each}
					</select>
				</div>

				{#if custom?.errors.when}
					{@render refusal(custom.errors.when, custom.clashId, 'when-error')}
				{/if}
				{#if custom?.errors.length}
					<p class="error-text" id="length-error">{custom.errors.length}</p>
				{/if}
			</div>

			<div class="field">
				<label for="note">Note <span class="muted optional">(optional)</span></label>
				<!-- No maxlength: browsers count an emoji as two, the server (the limit) as one. -->
				<input
					id="note"
					name="note"
					autocomplete="off"
					enterkeyhint="send"
					placeholder="walking the dog, happy to chat"
					value={custom?.values.note ?? ''}
					aria-invalid={custom?.errors.note ? 'true' : undefined}
					aria-describedby={custom?.errors.note ? 'note-error note-hint' : 'note-hint'}
				/>
				{#if custom?.errors.note}
					<p class="error-text" id="note-error">{custom.errors.note}</p>
				{/if}
				<p class="muted hint" id="note-hint">
					Up to {data.noteMaxLength} characters. Your friends see it with the time.
				</p>
			</div>

			<button class="btn btn-block" type="submit" disabled={posting}>Post</button>
			{@render undeliveredLine('custom')}
		</form>
	{/if}
</section>

<style>
	h2 {
		font-size: var(--text-lg);
	}

	.hint {
		font-size: var(--text-sm);
	}

	.optional {
		font-weight: 400;
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.status.idle {
		position: absolute;
	}

	.presets {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	/* The main thing on the screen: big enough to hit without aiming. */
	.preset {
		flex-wrap: wrap;
		column-gap: var(--space-2);
		row-gap: 0;
		min-height: 3.5rem;
		font-size: var(--text-lg);
	}

	/* The day on a line of its own; start and length side by side below it. */
	.when {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-4) var(--space-3);
	}

	.when .day,
	.when .refusal,
	.when > .error-text {
		grid-column: 1 / -1;
	}

	.see-slot {
		display: inline-flex;
		align-items: center;
		min-height: var(--tap);
		font-weight: 600;
	}
</style>
