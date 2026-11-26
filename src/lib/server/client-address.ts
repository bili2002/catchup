let logged = false;

/**
 * The address to key a rate limit on. `event.getClientAddress()` throws when the server was told
 * which header carries the visitor's address (`ADDRESS_HEADER`) and the proxy did not send it;
 * a rate-limited screen must not turn into an error page because of that. Everyone then shares
 * the one bucket `'unknown'`, and the cause is logged once per process, not per request.
 */
export function clientAddress(event: { getClientAddress(): string }): string {
	try {
		return event.getClientAddress();
	} catch (error) {
		if (!logged) {
			logged = true;
			console.error(
				"Could not read the visitor's address; rate limits share one bucket until this is fixed:",
				error
			);
		}
		return 'unknown';
	}
}

/** Lets the next failure be logged again. For tests. */
export function resetClientAddressLog(): void {
	logged = false;
}
