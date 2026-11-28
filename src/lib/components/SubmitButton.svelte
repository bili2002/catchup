<!--
	@component
	The button that sends a form posted with `enhanceInPlace`.

	While the post is on its way it looks switched off and says so to a screen reader
	(`aria-disabled`), but it is never `disabled`: a `disabled` button loses focus, and a person
	using a keyboard or a switch is then at the top of the page. A tap in the meantime sends
	nothing: `enhanceInPlace` drops it.

	Props:
	- `sending` — a post of this form is on its way.
	- `primary` — fill the button with the accent colour. Default false.
	- `block` — as wide as its column. Default false.
	- `button` — bindable: the element, for moving focus to it.
	- `children` — the button's text.

	```svelte
	<SubmitButton {sending} primary block>Join</SubmitButton>
	```
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	type Props = {
		sending: boolean;
		primary?: boolean;
		block?: boolean;
		button?: HTMLButtonElement;
		children: Snippet;
	};

	let { sending, primary = false, block = false, button = $bindable(), children }: Props = $props();
</script>

<button
	bind:this={button}
	class="btn"
	class:btn-primary={primary}
	class:btn-block={block}
	type="submit"
	aria-disabled={sending ? 'true' : undefined}
>
	{@render children()}
</button>

<style>
	/* Busy, not gone: the same look as a disabled button, with focus left where it is. */
	.btn[aria-disabled='true'] {
		opacity: 0.5;
		cursor: default;
	}
</style>
