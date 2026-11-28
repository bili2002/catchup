<!--
	@component
	The chat of a call, for the people on it: what was written (oldest first, the viewer's own lines
	on the right), a quiet line where someone joined, and a one-line field with Send. It sits under
	the call's card, so it is kept small: the list never grows past a few lines and scrolls inside
	itself. With scripts it starts at the newest line and follows new ones while the person is at
	the bottom; scrolled up to read, it stays where they put it.

	The form posts `?/say`, also before the page's scripts have loaded. A message the rules refuse
	comes back with its reason under the field and the text still in it. With scripts the page
	stays put while a message is sent: the field keeps the focus (and a phone its keyboard), and is
	emptied once the server has the message.

	Messages are text and nothing else: no markup is read from them and no links are made.

	Props:
	- `items` — the chat as the rules give it to this viewer (`listMessages`): messages and
	  "joined" lines, already in the order to show.
	- `tz` — the viewer's time zone, for the time beside each message.
	- `draft` — what is typed and not sent yet. Bound, and kept by the page: this component is
	  made anew when the viewer's place on the call changes, and the text must not go with it.
	- `refusal` — why the last message was refused, or `''`.
-->
<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { enhanceInPlace } from '#lib/enhance-in-place.ts';
	import type { ChatItem } from '#lib/server/chat/index.ts';
	import { formatTime } from '#lib/time.ts';
	import { afterSending } from './slot-page.ts';

	type Props = { items: ChatItem[]; tz: string; draft: string; refusal: string };

	let { items, tz, draft = $bindable(), refusal }: Props = $props();

	/** How near the end of the list (in pixels) still counts as being at it. */
	const AT_END_PX = 8;

	let list: HTMLElement;
	let field: HTMLInputElement;
	let form: HTMLFormElement;
	/** Why the last message did not reach the server at all (no signal, no answer). */
	let failure = $state('');
	/** A post is under way. Not shown anywhere: it only keeps a second tap from sending twice. */
	let sending = false;
	/** The list shows its newest line, so it goes on showing the newest as lines arrive. */
	let following = true;

	function noteScroll(): void {
		following = list.scrollHeight - list.scrollTop - list.clientHeight <= AT_END_PX;
	}

	$effect(() => {
		// Read, so that this runs again when the lines change: after they are on the page.
		void items;
		if (following) list.scrollTop = list.scrollHeight;
	});

	/**
	 * Brings the field and Send clear of the bar at the bottom of the screen and the button
	 * floating over it, by as little as it takes. A tap into a field that is already on screen
	 * scrolls nothing by itself, and Send may be lying under that button.
	 */
	function reveal(): void {
		form.scrollIntoView({ block: 'nearest' });
	}

	const inPlace = enhanceInPlace({
		onfailure: (message) => (failure = message),
		unchanged: "it wasn't sent"
	});

	// `enhanceInPlace` deals with a post that never arrived. What it does with one that did is
	// SvelteKit's `update()`, and that is wrong for a chat on two counts, so `update` is replaced
	// below with the same steps minus the resets:
	// - a sent message is answered with a redirect to this page, and following a redirect puts
	//   the focus on the page and scrolls to its top: after every message the field would lose
	//   the focus and a phone would close its keyboard;
	// - a refusal on an address that carries a flag (`?kept=1`) would be shown by going to the
	//   address without it, again as a navigation.
	// It lives here rather than in `enhanceInPlace` because that file was not this change's to
	// edit; an option there ("stay where you are") could take its place.
	const submit: SubmitFunction = async (input) => {
		if (sending) {
			input.cancel();
			return;
		}
		sending = true;
		const sent = draft;
		// Tapping Send moved the focus to the button on some phones, which closes the keyboard.
		field.focus({ preventScroll: true });
		const answered = await inPlace(input);
		return async (event) => {
			const { result } = event;
			const here =
				result.type === 'redirect' &&
				new URL(result.location, location.href).pathname === location.pathname;
			try {
				await answered?.({
					...event,
					update: async () => {
						if (result.type !== 'redirect') return event.update({ navigate: false });
						// Anywhere else (signed out meanwhile): go there as any redirect goes.
						if (!here) return event.update();
						// The server has the message: the field is free for the next one, and the
						// list goes to it when it arrives.
						draft = afterSending(draft, sent);
						following = true;
						// This page again, as the redirect says, with its data read afresh; `reset: false`
						// leaves the focus and the scroll position where they are.
						await goto(resolve('/slots/[id]', { id: page.params.id ?? '' }), {
							reset: false,
							refreshAll: true,
							replace: true
						});
					}
				});
			} finally {
				sending = false;
			}
		};
	};
</script>

<div class="chat">
	<!--
		A log: a screen reader reads out a line when it arrives. It is in the page from the start,
		empty or not, or the first line would not be announced. It can be scrolled, so with lines
		in it the keyboard must be able to reach it.
	-->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		class="log"
		class:filled={items.length > 0}
		role="log"
		aria-label="Chat"
		tabindex={items.length > 0 ? 0 : undefined}
		bind:this={list}
		onscroll={noteScroll}
	>
		{#if items.length > 0}
			<!-- The role is not redundant: Safari stops calling it a list once its bullets are gone. -->
			<ol role="list">
				<!-- Keyed by place: a "joined" line has no id, and lines are only ever added at the end. -->
				{#each items as item, at (at)}
					{#if item.kind === 'joined'}
						<li class="joined muted">{item.joinedName} joined</li>
					{:else}
						<li class="message" class:mine={item.mine}>
							{#if item.mine}
								<span class="heard-only">You</span>
							{:else}
								<span class="who">{item.authorName}</span>
							{/if}
							<!-- Its own direction: one message cannot reorder the name or time beside it. -->
							<span class="body" dir="auto">{item.body}</span>
							<time class="muted" datetime={new Date(item.at).toISOString()}>
								{formatTime(item.at, tz)}
							</time>
						</li>
					{/if}
				{/each}
			</ol>
		{/if}
	</div>

	<form method="POST" action="?/say" bind:this={form} use:enhance={submit}>
		<label>
			<span class="heard-only">Message</span>
			<!-- Bound, never set from the page's data: nothing but the person's typing changes it. -->
			<input
				type="text"
				name="body"
				placeholder="Message"
				autocomplete="off"
				enterkeyhint="send"
				bind:value={draft}
				bind:this={field}
				onfocus={reveal}
			/>
		</label>
		<!-- Never disabled: it may have the focus. A second tap while sending is dropped instead. -->
		<button class="btn btn-primary" type="submit">Send</button>
	</form>
	<!-- Always in the page, so that screen readers announce its text when it changes. -->
	<p class="error-text said" class:idle={!failure && !refusal} role="status">
		{failure || refusal}
	</p>
</div>

<style>
	.chat {
		display: flex;
		flex-direction: column;
	}

	/* A few lines tall at most, whatever was written: the call buttons above stay on screen. */
	.log {
		max-height: 11rem;
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	/* The gap to the field is outside the part that scrolls: a line cut off never touches it. */
	.log.filled {
		margin-bottom: var(--space-2);
	}

	ol {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.message {
		align-self: flex-start;
		max-width: 88%;
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-surface);
		/* A message may be 500 characters with no space in it: break it, never scroll sideways. */
		overflow-wrap: anywhere;
	}

	.message.mine {
		align-self: flex-end;
		border-color: transparent;
		background: var(--color-accent-soft);
	}

	.who {
		margin-inline-end: var(--space-1);
		font-weight: 600;
	}

	/* As written: the line breaks in a message are its own. */
	.body {
		white-space: pre-wrap;
	}

	time {
		margin-inline-start: var(--space-1);
		font-size: 0.75rem;
		white-space: nowrap;
	}

	.joined {
		align-self: center;
		font-size: var(--text-sm);
		text-align: center;
	}

	/*
	 * How far above the bottom of the screen the field stops when it is scrolled to (by `reveal`,
	 * or by the browser when the field is given the focus): clear of the bar there and of the
	 * "I'm free" button floating over it. The same sizes as in `ConfirmDetails`, which are the
	 * layout's (`.app-nav a`, `.free-button` in `src/routes/+layout.svelte`).
	 */
	form,
	input {
		scroll-margin-bottom: calc(
			3.5rem + 3.25rem + var(--space-4) + var(--space-2) + env(safe-area-inset-bottom)
		);
	}

	form {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	label {
		flex: 1;
		min-width: 0;
	}

	input {
		border-radius: var(--radius-pill);
		padding-inline: var(--space-4);
	}

	.said {
		margin-top: var(--space-2);
	}

	/* An empty status line stays in the page for screen readers but out of the column's spacing. */
	.said.idle {
		position: absolute;
		margin: 0;
	}

	/* In the page for screen readers only. */
	.heard-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
