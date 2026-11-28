<!--
	@component
	The chat of a call, for the people on it: what was written (oldest first, the viewer's own lines
	on the right), a quiet line where someone joined, and a one-line field with Send. It sits under
	the call's card, so it is kept small: the list never grows past a few lines and scrolls inside
	itself. With scripts it starts at the newest line and follows new ones while the person is at
	the bottom; scrolled up to read, it stays where they put it.

	The form posts `?/say`, also before the page's scripts have loaded. A message the rules refuse
	comes back with its reason under the field and the text still in it. With scripts the page
	stays put while a message is sent: the field keeps the focus (and a phone its keyboard), Send
	looks switched off, and the field is emptied once the server has the message.

	Messages are text and nothing else: no markup is read from them and no links are made, and
	line breaks and runs of spaces in them are drawn as one space (the field cannot type them).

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
	import SubmitButton from '#lib/components/SubmitButton.svelte';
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
	/** The form and the line under it that says why a message was not sent. */
	let compose: HTMLElement;
	/** Why the last message did not reach the server at all (no signal, no answer). */
	let failure = $state('');
	/** A post is under way: Send looks switched off (and a second tap is dropped). */
	let sending = $state(false);
	/** The list shows its newest line, so it goes on showing the newest as lines arrive. */
	let following = true;

	/**
	 * What each line is, not its place: from the 51st message on the oldest drops out at the top,
	 * and a "joined" line goes from the middle when that person leaves. Keyed by place, every line
	 * would take the text of the next one, and a screen reader would read them all out again. A
	 * "joined" line has no id: who and when stand in for one.
	 */
	function keyOf(item: ChatItem): string {
		return item.kind === 'joined' ? `joined-${item.at}-${item.joinedName}` : item.id;
	}

	function noteScroll(): void {
		following = list.scrollHeight - list.scrollTop - list.clientHeight <= AT_END_PX;
	}

	$effect(() => {
		// Read, so that this runs again when the lines change: after they are on the page.
		void items;
		if (following) list.scrollTop = list.scrollHeight;
	});

	/**
	 * Brings the field, Send and the line under them clear of the bar at the bottom of the screen,
	 * by as little as it takes. A tap into a field that is partly on screen scrolls nothing by
	 * itself, and Send may be lying under the bar.
	 */
	function reveal(): void {
		compose.scrollIntoView({ block: 'nearest' });
	}

	// The reason a message was not sent is read where it is shown: under the field, which may be
	// just above the bar, so it would land under the bar.
	$effect(() => {
		if (failure || refusal) reveal();
	});

	const inPlace = enhanceInPlace({
		onfailure: (message) => (failure = message),
		onsending: (now) => (sending = now),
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
		// Tapping Send moved the focus to the button on some phones, which closes the keyboard.
		// Also for a tap while a message is on its way, which `enhanceInPlace` drops.
		field.focus({ preventScroll: true });
		const sent = draft;
		const answered = await inPlace(input);
		if (!answered) return;
		return async (event) => {
			const { result } = event;
			const here =
				result.type === 'redirect' &&
				new URL(result.location, location.href).pathname === location.pathname;
			await answered({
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
				{#each items as item (keyOf(item))}
					{#if item.kind === 'joined'}
						<!-- Isolated: a name ending in a direction override cannot turn the words after it. -->
						<li class="joined muted"><bdi>{item.joinedName}</bdi> joined</li>
					{:else}
						<li class="message" class:mine={item.mine}>
							{#if item.mine}
								<span class="heard-only">You</span>
							{:else}
								<bdi class="who">{item.authorName}</bdi>
							{/if}
							<!-- Its own direction, as the name has: neither can reorder the time beside it. -->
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

	<!-- Brought clear of the bottom bar as one: the field, Send, and why a message was not sent. -->
	<div class="compose" bind:this={compose}>
		<form method="POST" action="?/say" use:enhance={submit}>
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
			<SubmitButton {sending} primary>Send</SubmitButton>
		</form>
		<!-- Always in the page, so that screen readers announce its text when it changes. -->
		<p class="error-text said" class:idle={!failure && !refusal} role="status">
			{failure || refusal}
		</p>
	</div>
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

	time {
		/* Its digits keep their order whatever direction the text before it runs in. */
		unicode-bidi: isolate;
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
	 * How far above the bottom of the screen the field, Send and the line under them stop when
	 * they are scrolled to (by `reveal`, or by the browser when the field is given the focus):
	 * clear of the bar there. Its height is the layout's (`.app-nav a` and the bar's top border
	 * in `src/routes/+layout.svelte`), which keeps no floating button on this page.
	 */
	.compose,
	input {
		scroll-margin-bottom: calc(3.5rem + 1px + var(--space-2) + env(safe-area-inset-bottom));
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
