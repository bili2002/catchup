<!--
	@component
	A call the viewer joined (`joined`): that they are in and who will call them (the heading),
	everyone else on it, and "Can't make it", which takes them off it after a confirm.

	`people` are the others on the call, the owner first: each with the way to reach them only when
	they are the viewer's friend (the slot rules decide; see `People`).
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import type { PersonOnCall } from '#lib/server/slots/index.ts';
	import People from './People.svelte';
	import SlotNote from './SlotNote.svelte';
	import Tick from './Tick.svelte';

	type Props = {
		heading: string;
		note: string | null;
		people: PersonOnCall[];
		/** The call's chat, placed under the card. */
		chat?: Snippet;
	};

	let { heading, note, people, chat }: Props = $props();
</script>

<div class="card stack settled">
	<Tick />
	<h1 class="page-title">{heading}</h1>
	<SlotNote {note} />
	<People {people} />
</div>

{@render chat?.()}

<ConfirmDetails
	label="Can't make it"
	action="?/leave"
	confirmLabel="Yes, leave"
	cancelLabel="Stay"
	button
>
	Leave this call?
</ConfirmDetails>
