<!--
	@component
	A friend's slot the viewer holds (`claimed-by-me`): the call is theirs, and the way to start it
	is the biggest thing on the page. "Can't make it" gives the slot back after a confirm.
-->
<script lang="ts">
	import ConfirmDetails from '#lib/components/ConfirmDetails.svelte';
	import ContactLinks from './ContactLinks.svelte';

	type Props = {
		heading: string;
		ownerName: string;
		note: string | null;
		contact: { phone: string | null; reachNote: string | null };
	};

	let { heading, ownerName, note, contact }: Props = $props();
</script>

<div class="card stack yours">
	<svg class="tick" viewBox="0 0 24 24" width="40" height="40" aria-hidden="true">
		<circle cx="12" cy="12" r="11" />
		<path d="m7 12.5 3.2 3.2L17 9" />
	</svg>
	<h1 class="page-title">{heading}</h1>
	{#if note}<p class="note">“{note}”</p>{/if}
	<ContactLinks name={ownerName} {contact} primary fallback />
</div>

<ConfirmDetails
	label="Can't make it"
	action="?/release"
	confirmLabel="Yes, give it back"
	cancelLabel="Keep it"
	button
>
	Give this call back? It opens again for {ownerName}'s other friends, and {ownerName} sees that you can't
	make it.
</ConfirmDetails>

<style>
	.yours {
		border-color: var(--color-accent);
		background: var(--color-accent-soft);
	}

	.tick circle {
		fill: var(--color-accent);
	}

	.tick path {
		fill: none;
		stroke: var(--color-on-accent);
		stroke-width: 2.2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	.note {
		overflow-wrap: anywhere;
	}

	@media (prefers-reduced-motion: no-preference) {
		.tick {
			animation: arrive 320ms ease-out;
		}

		@keyframes arrive {
			from {
				transform: scale(0.6);
				opacity: 0;
			}
		}
	}
</style>
