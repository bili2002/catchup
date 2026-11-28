import { isIPv6 } from 'node:net';

let logged = false;

/**
 * What `clientAddress` answers when the visitor's address cannot be read. Every visitor then has
 * this one address, so anything that limits by address must decide what that means for it.
 */
export const UNKNOWN_ADDRESS = 'unknown';

/**
 * The address to key a rate limit on. `event.getClientAddress()` throws when the server was told
 * which header carries the visitor's address (`ADDRESS_HEADER`) and the proxy did not send it;
 * a rate-limited screen must not turn into an error page because of that. Everyone then shares
 * the one bucket `UNKNOWN_ADDRESS`, and the cause is logged once per process, not per request.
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
		return UNKNOWN_ADDRESS;
	}
}

/** The eight 16-bit groups of an IPv6 address, or null when `address` is not one. */
function ipv6Groups(address: string): number[] | null {
	if (!isIPv6(address)) return null;
	let text = address.split('%')[0].toLowerCase();
	// A last part written as IPv4 (`::ffff:192.0.2.1`) is two groups.
	const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
	if (dotted) {
		const [a, b, c, d] = dotted.slice(1).map(Number);
		text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const [head, tail] = text.includes('::') ? text.split('::') : [text, null];
	const left = head ? head.split(':') : [];
	const right = tail ? tail.split(':') : [];
	const zeros = tail === null ? [] : Array<string>(8 - left.length - right.length).fill('0');
	return [...left, ...zeros, ...right].map((group) => parseInt(group, 16));
}

/**
 * What a limit on one visitor is keyed on, from `clientAddress`: an IPv4 address as it is (an
 * IPv4-mapped IPv6 one, `::ffff:192.0.2.1`, as that IPv4 address), and an IPv6 address as its
 * /64, which is what one home or phone connection is usually given whole: keyed one by one, its
 * addresses would be endless. Anything else (`UNKNOWN_ADDRESS`) as it is.
 */
export function addressBlock(address: string): string {
	const groups = ipv6Groups(address);
	if (!groups) return address;
	const mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
	if (mapped) {
		return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.');
	}
	return `${groups
		.slice(0, 4)
		.map((group) => group.toString(16))
		.join(':')}::/64`;
}

/** Lets the next failure be logged again. For tests. */
export function resetClientAddressLog(): void {
	logged = false;
}
