<!--
	@component
	The other people on a call, one to a row in the order given: a name, and "WhatsApp" and "Call"
	for those the viewer may reach. Nothing at all when there is nobody to list.

	Props:
	- `people` — each with a `name` and their `contact` from the slot rules, which is `null` for
	  someone who is not the viewer's friend. A friend who gave no phone number gets no buttons
	  either: the name is the whole row.
-->
<script lang="ts">
	import { whatsAppNumber } from './slot-page.ts';

	type Person = { name: string; contact: { phone: string | null } | null };
	type Props = { people: Person[] };

	let { people }: Props = $props();
</script>

{#if people.length > 0}
	<!-- The role is not redundant: Safari stops calling it a list once its bullets are gone. -->
	<ul role="list">
		<!-- Keyed by place: two people may have the same name, and no id of theirs is sent here. -->
		{#each people as person, at (at)}
			<li>
				<span class="name">{person.name}</span>
				{#if person.contact?.phone}
					<span class="links">
						<!-- `noreferrer` for the reason given in ContactLinks. -->
						<a
							class="btn"
							href="https://wa.me/{whatsAppNumber(person.contact.phone)}"
							rel="noreferrer"
							aria-label="WhatsApp {person.name}"
						>
							WhatsApp
						</a>
						<a class="btn" href="tel:{person.contact.phone}" aria-label="Call {person.name}">
							Call
						</a>
					</span>
				{/if}
			</li>
		{/each}
	</ul>
{/if}

<style>
	ul {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	/* A long name takes the row to itself and its buttons go under it. */
	li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		min-height: var(--tap);
	}

	.name {
		min-width: 0;
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.links {
		display: flex;
		gap: var(--space-2);
	}

	/* Two to a row beside a name on a phone: no wider than their words need, still a thumb tall. */
	.btn {
		padding-inline: var(--space-3);
	}
</style>
