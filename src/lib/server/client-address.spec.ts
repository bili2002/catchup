import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	clientAddress,
	resetClientAddressLog,
	UNKNOWN_ADDRESS
} from '#lib/server/client-address.ts';

describe('clientAddress', () => {
	beforeEach(() => resetClientAddressLog());
	afterEach(() => vi.restoreAllMocks());

	it("returns the visitor's address when the server knows it", () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});

		expect(clientAddress({ getClientAddress: () => '203.0.113.7' })).toBe('203.0.113.7');
		expect(log).not.toHaveBeenCalled();
	});

	it("falls back to one shared bucket when the address can't be read, logging the cause once", () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const cause = new Error('Address header was specified but is absent from request');
		const event = {
			getClientAddress: (): string => {
				throw cause;
			}
		};

		expect(clientAddress(event)).toBe('unknown');
		expect(clientAddress(event)).toBe('unknown');
		expect(clientAddress(event)).toBe('unknown');
		// The name by which whatever limits by address knows this bucket (sign-in leaves it out).
		expect(UNKNOWN_ADDRESS).toBe('unknown');

		expect(log).toHaveBeenCalledTimes(1);
		expect(log.mock.calls[0][1]).toBe(cause);
	});
});
