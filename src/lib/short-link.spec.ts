import { describe, expect, it } from 'vitest';
import { safeNext } from '#lib/safe-next.ts';
import { shortLinkPath } from '#lib/short-link.ts';

describe('shortLinkPath', () => {
	it('is /@ and the username, encoded where it must be, and a `next` that holds', () => {
		expect(shortLinkPath('mira.k_9-x')).toBe('/@mira.k_9-x');
		expect(shortLinkPath('мира')).toBe('/@%D0%BC%D0%B8%D1%80%D0%B0');
		for (const username of ['mira.k_9-x', 'мира']) {
			expect(safeNext(shortLinkPath(username))).toBe(shortLinkPath(username));
		}
	});
});
