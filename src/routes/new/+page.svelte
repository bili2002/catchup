<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { browser } from '$app/env';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { resolve } from '$app/paths';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import {
		chosenDay,
		chosenStart,
		dayOptions,
		DEFAULT_LENGTH_MINUTES,
		LENGTHS,
		nextStart,
		presets,
		startOptions
	} from '#lib/presets.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const MINUTE_MS = 60 * 1000;

	// The moment the screen's times are worked out from: the server's as the page arrives, then
	// moved on here each time a minute begins, so "Now · 30 min" names the minute it is tapped in.
	// It follows the server's clock (this device's, corrected by how far the two were apart when
	// the page started), because the server's clock decides what "now" is when a preset is posted.
	let ticked = $state<number | null>(null);
	let scripted = $state(false);
	onMount(() => {
		scripted = true;
		const serverAhead = data.now - Date.now();
		let timer: ReturnType<typeof setTimeout>;
		const untilNextMinute = () => MINUTE_MS - ((Date.now() + serverAhead) % MINUTE_MS);
		const advance = () => {
			ticked = Date.now() + serverAhead;
			clearTimeout(timer);
			timer = setTimeout(advance, untilNextMinute());
		};
		timer = setTimeout(advance, untilNextMinute());
		// Timers sleep while a phone has the page in the background: catch up when it is back.
		document.addEventListener('visibilitychange', advance);
		return () => {
			clearTimeout(timer);
			document.removeEventListener('visibilitychange', advance);
		};
	});
	const now = $derived(ticked ?? data.now);

	type FieldName = 'day' | 'start' | 'length' | 'note';
	type FormName = 'preset' | 'custom';

	/**
	 * What is in the page's fields before its scripts take over. The page arrives working, so a
	 * person may have picked a day or typed a note by then, and starting the scripts must not put
	 * the fields back. (Empty on the server, and when the page was reached from another screen.)
	 */
	function enteredEarly(): Partial<Record<FieldName, string>> {
		if (!browser) return {};
		const early: Record<string, string> = {};
		const fields = document.querySelector<HTMLFormElement>('form[action="?/custom"]');
		for (const [field, value] of fields ? new FormData(fields) : []) {
			if (typeof value === 'string') early[field] = value;
		}
		return early;
	}

	// What the person entered on this screen. A field shows this first, then what a refused post
	// sent back (the only source before scripts run), then its default.
	let entered = $state(enteredEarly());
	const enter = (field: FieldName) => (event: { currentTarget: { value: string } }) =>
		(entered[field] = event.currentTarget.value);

	const offered = $derived(presets(now, data.tz));
	const presetError = $derived(form?.preset);

	const days = $derived(dayOptions(now, data.tz));
	const custom = $derived(form?.custom);
	const errors = $derived(custom?.errors ?? {});
	// The day this screen was opened for (a day's "+" or a tapped time on the week screen), if it
	// was: then it is the custom row alone. From the address, or, on the page that answers a
	// refused post, from the form's own hidden field: that page's address names no day.
	const asked = $derived(data.day ?? custom?.asked ?? null);
	// What was picked on the screen, then what a refused post sent back, then the day the address
	// asked for (`data.day`).
	const day = $derived(chosenDay(days, [entered.day, custom?.values.day, data.day]));
	// Past times today are left out once scripts run. Before that the list cannot follow the day
	// field, so it holds the whole day and the server refuses a time that has passed.
	const starts = $derived(startOptions(scripted ? day.firstStart : 0));
	// As for the day: picked here, then sent back by a refused post, then asked for by the address
	// (`data.start`), each only while the list holds it.
	const start = $derived(
		chosenStart(starts, [entered.start, custom?.values.start, data.start], nextStart(now, data.tz))
	);

	// With scripts running: a second tap while a post is on its way does nothing, and a post that
	// never reached the server (no signal) leaves the screen as it is and says so in that form.
	let posting = $state(false);
	let undelivered = $state<{ which: FormName; message: string } | null>(null);
	const forms: Partial<Record<FormName, HTMLFormElement>> = {};
	let tapped: HTMLElement | null = null;
	let refused = false;

	const inPlace = (which: FormName, unchanged: string): SubmitFunction => {
		const submit = enhanceInPlace({
			onfailure: (message) => (undelivered = { which, message }),
			onsending: (sending) => {
				posting = sending;
				// Once the page shows the answer and the buttons work again.
				if (!sending) void tick().then(() => restoreFocus(which));
			},
			ondone: (result) => (refused = result.type === 'failure'),
			unchanged
		});
		return (input) => {
			tapped = input.submitter;
			refused = false;
			return submit(input);
		};
	};

	/**
	 * After a post that did not go through. A refusal moves focus to the first field it is about,
	 * where its reason is read out. Otherwise focus goes back to the button that was tapped if the
	 * browser dropped it (some do when a focused button is switched off while its post is under way).
	 */
	function restoreFocus(which: FormName): void {
		const atFault = refused
			? forms[which]?.querySelector<HTMLElement>('[aria-invalid="true"]')
			: null;
		if (atFault) atFault.focus();
		else if (document.activeElement === document.body && tapped?.isConnected) tapped.focus();
	}

	/** The ids of the messages that describe a field, for `aria-describedby`. */
	function describedBy(...ids: (string | false | null | undefined)[]): string | undefined {
		return ids.filter(Boolean).join(' ') || undefined;
	}
</script>

<svelte:head>
	<title>I'm free · Catchup</title>
</svelte:head>

<!-- Always in the page, so that screen readers announce its text when it changes. -->
{#snippet undeliveredLine(which: FormName)}
	{@const message = undelivered?.which === which ? undelivered.message : ''}
	<p class="error-text status" class:idle={!message} role="status">{message}</p>
{/snippet}

<!--
	Why something was not saved or posted, read out when it appears. `id` is what the fields it is
	about point at. When one of the person's own slots is in the way (`clashId`), there is a link
	to it: cancelling that one is how its time is changed.
-->
{#snippet refusal(id: string, message: string, clashId?: string | null)}
	<div class="refusal" role="alert">
		<p class="error-text" {id}>{message}</p>
		{#if clashId}
			<a class="see-slot" href={resolve('/slots/[id]', { id: clashId })}>See that slot</a>
		{/if}
	</div>
{/snippet}

<section class="stack">
	<h1 class="page-title">I'm free</h1>

	{#if asked === null}
		<form
			class="presets"
			method="POST"
			action="?/preset"
			bind:this={forms.preset}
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
					{preset.label}
				</button>
				{#if presetError?.id === preset.id}
					{@render refusal('preset-error', presetError.message, presetError.clashId)}
				{/if}
			{/each}
			<!-- A refusal about a preset that is no longer on offer (tonight's, late in the evening). -->
			{#if presetError && !offered.some((preset) => preset.id === presetError.id)}
				{@render refusal('preset-error', presetError.message, presetError.clashId)}
			{/if}
			{@render undeliveredLine('preset')}
		</form>
	{/if}

	<form
		class="card stack"
		method="POST"
		action="?/custom"
		bind:this={forms.custom}
		use:enhance={inPlace('custom', 'nothing was posted')}
	>
		{#if asked === null}
			<h2>Or pick a time</h2>
		{:else}
			<input type="hidden" name="asked" value={asked} />
		{/if}

		<div class="when">
			<div class="field day">
				<label for="day">Day</label>
				<select
					id="day"
					name="day"
					value={day.value}
					onchange={enter('day')}
					aria-invalid={errors.when ? 'true' : undefined}
					aria-describedby={describedBy(errors.when && 'when-error')}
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
					onchange={enter('start')}
					aria-invalid={errors.when ? 'true' : undefined}
					aria-describedby={describedBy(errors.when && 'when-error')}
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
					value={entered.length ?? custom?.values.length ?? String(DEFAULT_LENGTH_MINUTES)}
					onchange={enter('length')}
					aria-invalid={errors.length ? 'true' : undefined}
					aria-describedby={describedBy(errors.length && 'length-error')}
				>
					{#each LENGTHS as length (length.minutes)}
						<option value={String(length.minutes)}>{length.label}</option>
					{/each}
				</select>
			</div>

			{#if errors.when}
				{@render refusal('when-error', errors.when, custom?.clashId)}
			{/if}
			{#if errors.length}
				{@render refusal('length-error', errors.length)}
			{/if}
		</div>

		<div class="field">
			<label for="note">Note</label>
			<!-- No maxlength: browsers count an emoji as two, the server (the limit) as one. -->
			<input
				id="note"
				name="note"
				autocomplete="off"
				enterkeyhint="send"
				placeholder="let's yap / league duo?"
				value={entered.note ?? custom?.values.note ?? ''}
				oninput={enter('note')}
				aria-invalid={errors.note ? 'true' : undefined}
				aria-describedby={describedBy(errors.note && 'note-error')}
			/>
			{#if errors.note}
				{@render refusal('note-error', errors.note)}
			{/if}
		</div>

		<!-- The one thing to do on the screen for a day; under the presets it is the second. -->
		<button
			class="btn btn-block"
			class:btn-primary={asked !== null}
			type="submit"
			disabled={posting}
		>
			Post
		</button>
		{@render undeliveredLine('custom')}
	</form>
</section>

<style>
	h2 {
		font-size: var(--text-lg);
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
		min-height: 3.5rem;
		font-size: var(--text-lg);
		text-align: center;
	}

	/* The day on a line of its own; start and length side by side below it. */
	.when {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-4) var(--space-3);
	}

	.when .day,
	.when .refusal {
		grid-column: 1 / -1;
	}

	.see-slot {
		display: inline-flex;
		align-items: center;
		min-height: var(--tap);
		font-weight: 600;
	}
</style>
