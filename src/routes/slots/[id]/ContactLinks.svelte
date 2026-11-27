<!--
	@component
	How to reach the other person of a claimed slot: "WhatsApp" and "Call" when they gave a phone
	number, and their own note on how to reach them when they wrote one.

	Props:
	- `name` — the other person's name.
	- `contact` — their `{ phone, reachNote }` from the slot rules; either may be `null`.
	- `primary` — the viewer is the one who calls: WhatsApp becomes the biggest thing on the page.
	- `fallback` — say "Message «name» the way you usually do" when there is neither a number nor
	  a note. For the caller only.
-->
<script lang="ts">
	import { whatsAppNumber } from './slot-page.ts';

	type Props = {
		name: string;
		contact: { phone: string | null; reachNote: string | null };
		primary?: boolean;
		fallback?: boolean;
	};

	let { name, contact, primary = false, fallback = false }: Props = $props();
</script>

{#if contact.phone}
	<div class="links">
		<!--
			`noreferrer`: this page may have been opened from a shared link, whose address carries
			the sharer's invite token. The one link that leaves the site must not pass that on.
		-->
		<a
			class="btn btn-block"
			class:btn-primary={primary}
			class:big={primary}
			href="https://wa.me/{whatsAppNumber(contact.phone)}"
			rel="noreferrer"
		>
			WhatsApp
		</a>
		<a class="btn btn-block" class:big={primary} href="tel:{contact.phone}">Call</a>
	</div>
{/if}
{#if contact.reachNote}
	<p>{name} says: “{contact.reachNote}”</p>
{:else if fallback && !contact.phone}
	<p>Message {name} the way you usually do</p>
{/if}

<style>
	.links {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.big {
		min-height: 3.5rem;
		font-size: var(--text-lg);
	}
</style>
