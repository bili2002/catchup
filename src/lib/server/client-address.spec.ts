import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	addressBlock,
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

describe('addressBlock', () => {
	it('keys an IPv4 address as it is', () => {
		expect(addressBlock('203.0.113.7')).toBe('203.0.113.7');
		expect(addressBlock('198.51.100.200')).toBe('198.51.100.200');
	});

	it('keys an IPv4-mapped IPv6 address as its IPv4 address, however it is written', () => {
		expect(addressBlock('::ffff:203.0.113.7')).toBe('203.0.113.7');
		expect(addressBlock('::FFFF:203.0.113.7')).toBe('203.0.113.7');
		expect(addressBlock('::ffff:cb00:7107')).toBe('203.0.113.7');
		expect(addressBlock('0:0:0:0:0:ffff:203.0.113.7')).toBe('203.0.113.7');
	});

	it('keys an IPv6 address as its /64, so one connection is one visitor', () => {
		const block = '2001:db8:aa:bb::/64';
		expect(addressBlock('2001:db8:aa:bb::1')).toBe(block);
		expect(addressBlock('2001:db8:aa:bb:ffff:ffff:ffff:ffff')).toBe(block);
		expect(addressBlock('2001:0DB8:00AA:00BB:1:2:3:4')).toBe(block);
		expect(addressBlock('2001:db8:aa:bc::1')).toBe('2001:db8:aa:bc::/64');
		expect(addressBlock('2001:db8::1')).toBe('2001:db8:0:0::/64');
		expect(addressBlock('::1')).toBe('0:0:0:0::/64');
		expect(addressBlock('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
		// An embedded IPv4 that is not the mapped kind is still IPv6.
		expect(addressBlock('64:ff9b::203.0.113.7')).toBe('64:ff9b:0:0::/64');
	});

	it('keys anything else as it is', () => {
		expect(addressBlock(UNKNOWN_ADDRESS)).toBe(UNKNOWN_ADDRESS);
		expect(addressBlock('')).toBe('');
		expect(addressBlock('not an address')).toBe('not an address');
	});
});
