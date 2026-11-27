<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { browser } from '$app/env';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { resolve } from '$app/paths';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import {
		chosenDay,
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

	type FieldName = 'day' | 'start' | 'length' | 'note' | 'phone' | 'reachNote';
	type FormName = 'contact' | 'preset' | 'custom';

	/**
	 * What is in the page's fields before its scripts take over. The page arrives working, so a
	 * person may have picked a day or typed a note by then, and starting the scripts must not put
	 * the fields back. (Empty on the server, and when the page was reached from another screen.)
	 */
	function enteredEarly(): Partial<Record<FieldName, string>> {
		if (!browser) return {};
		const early: Record<string, string> = {};
		for (const name of ['contact', 'custom']) {
			const fields = document.querySelector<HTMLFormElement>(`form[action="?/${name}"]`);
			for (const [field, value] of fields ? new FormData(fields) : []) {
				// The contact step's `day` is its hidden field: carried along, not entered.
				if (name === 'contact' && field === 'day') continue;
				if (typeof value === 'string') early[field] = value;
			}
		}
		return early;
	}

	// What the person entered on this screen. A field shows this first, then what a refused post
	// sent back (the only source before scripts run), then its default.
	let entered = $state(enteredEarly());
	const enter = (field: FieldName) => (event: { currentTarget: { value: string } }) =>
		(entered[field] = event.currentTarget.value);

	// The server refuses a post from someone it cannot give friends a way to reach, also when this
	// page was loaded while they still had one.
	const asksContact = $derived(data.needsContact || form?.needsContact === true);
	const contact = $derived(form?.contact);

	const offered = $derived(presets(now, data.tz));
	const presetError = $derived(form?.preset);

	const days = $derived(dayOptions(now, data.tz));
	const custom = $derived(form?.custom);
	// The day the address asked for. The answer to a post is a page at the action's address, with
	// or without scripts, and the day is not in that one: so the contact step, which leads on to
	// the custom row, carries the day in a hidden field and its action hands it back.
	const askedDay = $derived(form?.day ?? data.day);
	const day = $derived(chosenDay(days, [entered.day, custom?.values.day, askedDay]));
	// Past times today are left out once scripts run. Before that the list cannot follow the day
	// field, so it holds the whole day and the server refuses a time that has passed.
	const starts = $derived(startOptions(scripted ? day.firstStart : 0));
	const start = $derived.by(() => {
		const wanted = entered.start ?? custom?.values.start ?? '';
		return starts.includes(wanted) ? wanted : nextStart(now, data.tz);
	});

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
	<!-- Always in the page, so that screen readers announce its text when it changes. -->
	<p class="status" class:idle={!form?.contactSaved} role="status">
		{form?.contactSaved ? "Saved. Now say when you're free." : ''}
	</p>

	{#if asksContact}
		{@const errors = contact?.errors ?? {}}
		<h1 class="page-title">How can a friend reach you?</h1>
		<p>
			When a friend takes your slot, they call or message you. Add a phone number, a short note, or
			both.
		</p>
		<form
			class="card stack"
			method="POST"
			action="?/contact"
			bind:this={forms.contact}
			use:enhance={inPlace('contact', 'nothing was saved')}
		>
			{#if askedDay}<input type="hidden" name="day" value={askedDay} />{/if}
			<div class="field">
				<label for="phone">Phone number</label>
				<input
					id="phone"
					name="phone"
					type="tel"
					autocomplete="tel"
					placeholder="+15550100"
					value={entered.phone ?? contact?.values.phone ?? ''}
					oninput={enter('phone')}
					aria-invalid={errors.phone || errors.form ? 'true' : undefined}
					aria-describedby={describedBy(
						errors.phone && 'phone-error',
						errors.form && 'contact-error'
					)}
				/>
				{#if errors.phone}
					{@render refusal('phone-error', errors.phone)}
				{/if}
			</div>

			<div class="field">
				<label for="reachNote">How to reach me</label>
				<input
					id="reachNote"
					name="reachNote"
					autocomplete="off"
					placeholder="WhatsApp is best"
					value={entered.reachNote ?? contact?.values.reachNote ?? ''}
					oninput={enter('reachNote')}
					aria-invalid={errors.reachNote || errors.form ? 'true' : undefined}
					aria-describedby={describedBy(
						errors.reachNote && 'reachNote-error',
						errors.form && 'contact-error'
					)}
				/>
				{#if errors.reachNote}
					{@render refusal('reachNote-error', errors.reachNote)}
				{/if}
			</div>

			<p class="muted hint">Only the friend who claims your slot sees this.</p>
			{#if errors.form}
				{@render refusal('contact-error', errors.form)}
			{/if}
			<button class="btn btn-primary btn-block" type="submit" disabled={posting}>
				Save and continue
			</button>
			{@render undeliveredLine('contact')}
		</form>
	{:else}
		{@const errors = custom?.errors ?? {}}
		<h1 class="page-title">I'm free</h1>
		<p class="muted">One tap, and your friends see you're around for a call.</p>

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

		<form
			class="card stack"
			method="POST"
			action="?/custom"
			bind:this={forms.custom}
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
				<label for="note">Note <span class="muted optional">(optional)</span></label>
				<!-- No maxlength: browsers count an emoji as two, the server (the limit) as one. -->
				<input
					id="note"
					name="note"
					autocomplete="off"
					enterkeyhint="send"
					placeholder="walking the dog, happy to chat"
					value={entered.note ?? custom?.values.note ?? ''}
					oninput={enter('note')}
					aria-invalid={errors.note ? 'true' : undefined}
					aria-describedby={describedBy(errors.note && 'note-error', 'note-hint')}
				/>
				{#if errors.note}
					{@render refusal('note-error', errors.note)}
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
