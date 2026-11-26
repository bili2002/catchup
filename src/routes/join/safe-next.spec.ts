import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-next.ts';

describe('safeNext', () => {
	it('keeps a path on this site, with its query and fragment', () => {
		expect(safeNext('/')).toBe('/');
		expect(safeNext('/friends')).toBe('/friends');
		expect(safeNext('/slots/abc?via=tok#claim')).toBe('/slots/abc?via=tok#claim');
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
		'/friends\u0000'
	])('refuses %j', (next) => {
		expect(safeNext(next)).toBe('/');
	});
});
