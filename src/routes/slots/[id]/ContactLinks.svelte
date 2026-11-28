<!--
	@component
	How to reach the other person of a claimed slot: "WhatsApp" and "Call" when they gave a phone
	number, and "Message «name» the way you usually do" when they gave none.

	Props:
	- `name` — the other person's name. It is in what a screen reader calls each link ("WhatsApp
	  Bob"), since a page may list buttons for several people.
	- `contact` — theirs from the slot rules; the phone number is the only part shown, and it may
	  be `null`.
	- `primary` — the viewer is the one who calls: WhatsApp becomes the biggest thing on the page.
-->
<script lang="ts">
	import { whatsAppNumber } from './slot-page.ts';

	type Props = {
		name: string;
		contact: { phone: string | null };
		primary?: boolean;
	};

	let { name, contact, primary = false }: Props = $props();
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
			aria-label="WhatsApp {name}"
		>
			WhatsApp
		</a>
		<a
			class="btn btn-block"
			class:big={primary}
			href="tel:{contact.phone}"
			aria-label="Call {name}"
		>
			Call
		</a>
	</div>
{:else}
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
