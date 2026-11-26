<!--
	@component
	One button that gets a link (and a sentence to go with it) out of the app.

	It tries, in order:
	1. the phone's share sheet (`navigator.share`), unless `copyOnly` is set;
	2. the clipboard, with "Copied" shown on the button for two seconds;
	3. a read-only field holding the same text, focused and selected, to copy by hand. This is
	   what happens on a plain-http address, where browsers offer neither of the other two.

	Props:
	- `url` — the link to share. Pass an absolute URL.
	- `text` — the sentence shared with the link. With an empty string only the link is shared.
	- `label` — the button's text. Default "Share".
	- `primary` — fill the button with the accent colour. Default false.
	- `copyOnly` — never open the share sheet, only copy. For a link meant for the person's own
	  other device, such as a sign-in link. Default false.

	What lands on the clipboard and in the read-only field is `text`, a space, then `url`.

	```svelte
	<ShareButton text="Join me on Catchup" url={data.inviteUrl} primary />
	<ShareButton text="" url={form.deviceUrl} label="Copy link" copyOnly />
	```
-->
<script lang="ts">
	import { onDestroy, tick } from 'svelte';

	type Props = {
		text: string;
		url: string;
		label?: string;
		primary?: boolean;
		copyOnly?: boolean;
	};

	let { text, url, label = 'Share', primary = false, copyOnly = false }: Props = $props();

	const COPIED_MS = 2000;
	const content = $derived(text ? `${text} ${url}` : url);

	let copied = $state(false);
	let byHand = $state(false);
	let byHandField = $state<HTMLTextAreaElement>();
	let timer: ReturnType<typeof setTimeout> | undefined;

	onDestroy(() => clearTimeout(timer));

	async function share(): Promise<void> {
		if (!copyOnly && typeof navigator.share === 'function') {
			try {
				await navigator.share(text ? { text, url } : { url });
				return;
			} catch (error) {
				// The person closed the share sheet: nothing to do, and nothing to tell them.
				if (error instanceof DOMException && error.name === 'AbortError') return;
			}
		}
		try {
			// On a plain-http address `navigator.clipboard` is undefined and this throws.
			await navigator.clipboard.writeText(content);
			copied = true;
			clearTimeout(timer);
			timer = setTimeout(() => (copied = false), COPIED_MS);
		} catch {
			// Show the text, and take the person to it: focusing the field selects what is in it.
			byHand = true;
			await tick();
			byHandField?.focus();
		}
	}
</script>

<div class="share">
	<button class="btn" class:btn-primary={primary} type="button" onclick={share}>
		{copied ? 'Copied' : label}
	</button>
	<span class="status" role="status">
		{copied
			? 'Copied to the clipboard'
			: byHand
				? "This browser can't share or copy here. The text is in the field below: copy it by hand."
				: ''}
	</span>
	{#if byHand}
		<label class="field">
			<span class="muted">This browser can't share or copy here. Select the text and copy it:</span>
			<textarea
				readonly
				rows="3"
				value={content}
				bind:this={byHandField}
				onfocus={(event) => event.currentTarget.select()}></textarea>
		</label>
	{/if}
</div>

<style>
	.share {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-2);
	}

	.field {
		align-self: stretch;
		font-size: var(--text-sm);
	}

	/* For screen readers only: the button's own text already shows "Copied". */
	.status {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
