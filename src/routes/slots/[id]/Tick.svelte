<!--
	@component
	The tick above the heading of a call the viewer is on as a friend: the one they claimed, or one
	they joined. For the eye only.
-->
<svg class="tick" viewBox="0 0 24 24" width="40" height="40" aria-hidden="true">
	<circle cx="12" cy="12" r="11" />
	<path d="m7 12.5 3.2 3.2L17 9" />
</svg>

<style>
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
