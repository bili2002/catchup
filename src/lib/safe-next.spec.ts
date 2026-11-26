import { describe, expect, it } from 'vitest';
import { safeNext } from '#lib/safe-next.ts';

describe('safeNext', () => {
	it('keeps a path on this site, with its query and fragment', () => {
		expect(safeNext('/')).toBe('/');
		expect(safeNext('/friends')).toBe('/friends');
		expect(safeNext('/slots/abc?via=tok#claim')).toBe('/slots/abc?via=tok#claim');
		// Already percent-encoded: plain ASCII, so it can travel in a header.
		expect(safeNext('/slots/%E6%97%A5')).toBe('/slots/%E6%97%A5');
	});

	it('falls back to the feed when there is nothing to go to', () => {
		expect(safeNext(null)).toBe('/');
		expect(safeNext(undefined)).toBe('/');
		expect(safeNext('')).toBe('/');
	});

	it.each([
		'//example.com',
		'//example.com/slots/abc',
		'/\\example.com',
		'\\/example.com',
		'https://example.com',
		'http:example.com',
		'javascript:alert(1)',
		'example.com',
		'slots/abc',
		' /friends',
		'/\t/example.com',
		'/\n/example.com',
		'/\r\\example.com',
		'/friends\u0000',
		// Not printable ASCII: `redirect()` cannot put these in a header and would fail instead.
		'/日',
		'/caf\u00e9',
		'/a b',
		'/friends\u2028',
		'/\uff0f/example.com'
	])('refuses %j', (next) => {
		expect(safeNext(next)).toBe('/');
	});
});
