<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { browser } from '$app/env';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { resolve } from '$app/paths';
	import { audienceSummary, type AudienceMode } from '#lib/audience-text.ts';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import {
		chosenDay,
		dayOptions,
		DEFAULT_LENGTH_MINUTES,
		LENGTHS,
		nextStart,
		postedStart,
		presets,
		quarterStart,
		stepLabel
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

	type FieldName = 'day' | 'note';
	type FormName = 'preset' | 'custom';

	/**
	 * The page's one form as the server drew it, before the scripts took over, or `null` (on the
	 * server, and when the page was reached from another screen).
	 */
	function drawnForm(): HTMLFormElement | null {
		return browser ? document.querySelector<HTMLFormElement>('form#post') : null;
	}

	/**
	 * What is in the page's fields before its scripts take over. The page arrives working, so a
	 * person may have picked a day or typed a note by then, and starting the scripts must not put
	 * the fields back. (Empty on the server, and when the page was reached from another screen.)
	 */
	function enteredEarly(): Partial<Record<FieldName, string>> {
		const early: Record<string, string> = {};
		const fields = drawnForm();
		for (const [field, value] of fields ? new FormData(fields) : []) {
			if (typeof value === 'string') early[field] = value;
		}
		return early;
	}

	/** The audience as chosen before the scripts took over, or `null` without a drawn control. */
	function audienceEarly(): { mode: AudienceMode; picked: string[] } | null {
		const fields = drawnForm();
		const mode = fields ? new FormData(fields).get('audience') : null;
		if (mode !== 'all' && mode !== 'only' && mode !== 'except') return null;
		const picked = new FormData(fields!).getAll('picked');
		return { mode, picked: picked.filter((id): id is string => typeof id === 'string') };
	}

	// What the person entered on this screen. A field shows this first, then what a refused post
	// sent back (the only source before scripts run), then its default.
	let entered = $state(enteredEarly());
	const enter = (field: FieldName) => (event: { currentTarget: { value: string } }) =>
		(entered[field] = event.currentTarget.value);

	const offered = $derived(presets(now, data.tz));
	const presetError = $derived(form?.preset);

	// Who sees the slot. A preset posts it too: the presets and the custom row are buttons of one
	// form. The choice and whether its part is open are the page's own from the first drawing on
	// (which, without scripts, is of a refused post: the choice as posted, open if it was not "All
	// friends" or was what the post was refused for). Were they attributes following `form`, the
	// part would shut and the ticks would go as soon as a post is sent. A choice made, or the part
	// opened, before the scripts started is found in the page and kept.
	const audienceAnswer = $derived(form?.audience ?? null);
	const audienceError = $derived(audienceAnswer?.error ?? null);
	const early = audienceEarly();
	let mode = $state<AudienceMode>(early?.mode ?? untrack(() => form?.audience?.mode) ?? 'all');
	let picked = $state<string[]>(early?.picked ?? untrack(() => form?.audience?.picked) ?? []);
	let audienceOpen = $state(
		(browser && document.querySelector<HTMLDetailsElement>('#audience')?.open === true) ||
			untrack(() => {
				const answer = form?.audience;
				return answer !== undefined && (answer.error !== null || answer.mode !== 'all');
			})
	);
	const pickedCount = $derived(data.friends.filter((friend) => picked.includes(friend.id)).length);
	// With no friends there is nobody to choose, unless a post was refused for whom it was for
	// (its friends went meanwhile): the reason must be seen.
	const showAudience = $derived(data.friends.length > 0 || audienceError !== null);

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

	// The start field is the phone's own time picker. As for the day: set here (also before the
	// scripts started: the binding takes that up), then sent back by a refused post, then asked for
	// by the address (`data.start`); until then the next quarter hour, moving on with the clock.
	let startSet = $state<string | null>(null);
	const start = $derived(startSet ?? custom?.values.start ?? data.start ?? nextStart(now, data.tz));
	// Today, a time before the next quarter hour is out of range. Only with scripts: before that
	// this attribute could not follow the day field.
	const startMin = $derived(scripted && day.firstStart > 0 ? stepLabel(day.firstStart) : undefined);

	/**
	 * Any minute can be set (phones' pickers ignore the steps): on leaving the field it shows the
	 * start the server will take (`postedStart`), or the quarter hour it falls in when the server
	 * will refuse it. Not while typing: a keyboard enters "45" as 18:04 first.
	 */
	function snapStart(): void {
		if (startSet === null) return;
		const posted = postedStart(startSet, day.value, now, data.tz);
		startSet = posted.ok ? posted.start : (quarterStart(startSet) ?? startSet);
	}

	// The length, one chip of `LENGTHS`: as picked (also before the scripts started: the binding
	// takes that up), else as a refused post sent it, else the default.
	const lengthOffered = (value: string | undefined) =>
		LENGTHS.some(({ minutes }) => String(minutes) === value) ? value : undefined;
	let length = $state(
		untrack(() => lengthOffered(form?.custom?.values.length)) ?? String(DEFAULT_LENGTH_MINUTES)
	);

	// With scripts running: a second tap while a post is on its way does nothing, and a post that
	// never reached the server (no signal) leaves the screen as it is and says so under the part
	// that was tapped: the presets, or the custom row.
	let posting = $state(false);
	let undelivered = $state<{ which: FormName; message: string } | null>(null);
	let postForm: HTMLFormElement | undefined;
	let tapped: HTMLElement | null = null;
	let which: FormName = 'custom';
	let refused = false;

	const submit = enhanceInPlace({
		onfailure: (message) => (undelivered = message ? { which, message } : null),
		onsending: (sending) => {
			posting = sending;
			// Once the page shows the answer and the buttons work again.
			if (!sending) void tick().then(restoreFocus);
		},
		ondone: (result) => {
			refused = result.type === 'failure';
			// A refusal of whom it was for is read in the part that says so: open it.
			const answer: unknown = result.type === 'failure' ? result.data?.audience : null;
			if (typeof answer === 'object' && answer !== null && 'error' in answer && answer.error) {
				audienceOpen = true;
			}
		},
		unchanged: 'nothing was posted'
	});
	const inPlace: SubmitFunction = (input) => {
		// A post sent while one is on its way is dropped (`enhanceInPlace`): it must not take over
		// where the answer to the first is shown, or where focus goes back to. `posting` is true
		// exactly while one is on its way.
		if (!posting) {
			// The button's `formaction` says which: a preset, or the custom row (also the Go key).
			which = input.action.search.includes('/preset') ? 'preset' : 'custom';
			tapped = input.submitter;
			refused = false;
		}
		return submit(input);
	};

	/**
	 * After a post that did not go through. A refusal moves focus to the first field it is about,
	 * where its reason is read out. Otherwise focus goes back to the button that was tapped if the
	 * browser dropped it (some do when a focused button is switched off while its post is under way).
	 */
	function restoreFocus(): void {
		const atFault = refused ? postForm?.querySelector<HTMLElement>('[aria-invalid="true"]') : null;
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

	<!--
		One form for the presets and the custom row, so that who sees the slot (above them both) goes
		with either. Each preset posts to `?/preset` (its `formaction`); everything else, the Go key
		in a field included, posts the custom row.
	-->
	<form
		id="post"
		class="stack"
		method="POST"
		action="?/custom"
		novalidate
		bind:this={postForm}
		use:enhance={inPlace}
	>
		<!--
			The form's default button, which the Go key presses: it must come before the presets, or
			the Go key in the note would post "Now · 30 min". Drawn (clipped), so every browser counts
			it, and out of reach of taps, the tab key and screen readers: "Post" below is the one.
		-->
		<button class="default-post" type="submit" tabindex="-1" aria-hidden="true">Post</button>

		{#if showAudience}
			<details class="audience" id="audience" bind:open={audienceOpen}>
				<summary>{audienceSummary(mode, pickedCount)}</summary>
				<fieldset aria-describedby={audienceError ? 'audience-error' : undefined}>
					<legend class="hidden-legend">Who sees it</legend>
					<label class="choice">
						<input type="radio" name="audience" value="all" bind:group={mode} />
						All friends
					</label>
					<label class="choice">
						<input type="radio" name="audience" value="only" bind:group={mode} />
						Only…
					</label>
					<label class="choice">
						<input type="radio" name="audience" value="except" bind:group={mode} />
						All except…
					</label>
					<ul class="friend-list">
						{#each data.friends as friend (friend.id)}
							<li>
								<label class="choice">
									<input
										type="checkbox"
										name="picked"
										value={friend.id}
										bind:group={picked}
										aria-invalid={audienceError ? 'true' : undefined}
									/>
									<span class="name">{friend.name}</span>
									{#if friend.username}<span class="muted username">{friend.username}</span>{/if}
								</label>
							</li>
						{/each}
					</ul>
					{#if audienceError}
						{@render refusal('audience-error', audienceError)}
					{/if}
				</fieldset>
			</details>
		{/if}

		{#if asked === null}
			<div class="presets">
				{#each offered as preset (preset.id)}
					<button
						class="btn btn-primary btn-block preset"
						type="submit"
						formaction="?/preset"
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
			</div>
		{/if}

		<div class="card stack">
			{#if asked === null}
				<h2>Or pick a time</h2>
			{:else}
				<input type="hidden" name="asked" value={asked} />
			{/if}
			<div class="when">
				<div class="field">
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
					<input
						id="start"
						name="start"
						type="time"
						step="900"
						min={startMin}
						bind:value={() => start, (value: string) => (startSet = value)}
						onblur={snapStart}
						aria-invalid={errors.when ? 'true' : undefined}
						aria-describedby={describedBy(errors.when && 'when-error')}
					/>
				</div>

				<fieldset
					class="lengths"
					role="radiogroup"
					aria-invalid={errors.length ? 'true' : undefined}
					aria-describedby={describedBy(errors.length && 'length-error')}
				>
					<legend>For</legend>
					<div class="chips">
						{#each LENGTHS as option (option.minutes)}
							{@const value = String(option.minutes)}
							<label class="chip">
								<input
									type="radio"
									name="length"
									{value}
									aria-label={option.spoken}
									bind:group={length}
								/>
								{option.label}
							</label>
						{/each}
					</div>
				</fieldset>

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
		</div>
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

	/* The day and the start side by side; the length's chips on a line of their own below. */
	.when {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-4) var(--space-3);
	}

	.when .lengths,
	.when .refusal {
		grid-column: 1 / -1;
	}

	/* iOS centres the time in its field; the day's is at the start. */
	#start::-webkit-date-and-time-value {
		text-align: start;
	}

	.lengths {
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}

	.lengths legend {
		margin-bottom: var(--space-2);
		padding: 0;
		font-weight: 600;
	}

	/* Five on one line at 375 px. The radio itself is invisible over its chip, which shows it. */
	.chips {
		display: flex;
		gap: var(--space-2);
	}

	.chip {
		position: relative;
		display: flex;
		flex: 1 1 0;
		align-items: center;
		justify-content: center;
		min-height: var(--tap);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-pill);
		background: var(--color-surface);
		font-weight: 600;
		white-space: nowrap;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	.chip input {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		opacity: 0;
		cursor: pointer;
	}

	.chip:has(input:checked) {
		border-color: var(--color-accent);
		background: var(--color-accent);
		color: var(--color-on-accent);
	}

	.chip:has(input:focus-visible) {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	/* Forced colours drop the accent: the chosen chip takes the system's highlight. */
	@media (forced-colors: active) {
		.chip:has(input:checked) {
			background: Highlight;
			color: HighlightText;
			forced-color-adjust: none;
		}
	}

	/* Rendered, so that every browser takes it as the form's default button, but never seen. */
	.default-post,
	.hidden-legend {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	.default-post {
		pointer-events: none;
	}

	/* Who sees it: one quiet line until opened. */
	.audience summary {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: var(--tap);
		margin-block: calc(-1 * var(--space-2));
		color: var(--color-accent);
		font-weight: 600;
		cursor: pointer;
		list-style: none;
		-webkit-tap-highlight-color: transparent;
	}

	.audience summary::-webkit-details-marker {
		display: none;
	}

	.audience summary::after {
		content: '';
		width: 0.45em;
		height: 0.45em;
		border-right: 2px solid currentColor;
		border-bottom: 2px solid currentColor;
		transform: translateY(-0.15em) rotate(45deg);
	}

	.audience[open] summary::after {
		transform: translateY(0.1em) rotate(-135deg);
	}

	.audience fieldset {
		display: flex;
		flex-direction: column;
		margin: var(--space-2) 0 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}

	.choice {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: var(--tap);
	}

	.choice input {
		width: 1.25rem;
		height: 1.25rem;
		margin: 0;
		flex: none;
		accent-color: var(--color-accent);
	}

	.choice .name,
	.choice .username {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.friend-list {
		margin: var(--space-1) 0 0;
		padding: 0 0 0 var(--space-5);
		border-left: 2px solid var(--color-border);
		list-style: none;
	}

	/* The friends are for "Only…" and "All except…": with "All friends" there is nobody to pick. */
	.audience:has(input[name='audience'][value='all']:checked) .friend-list {
		display: none;
	}

	.see-slot {
		display: inline-flex;
		align-items: center;
		min-height: var(--tap);
		font-weight: 600;
	}
</style>
