import { describe, expect, it } from 'vitest';
import { isLaunchPage } from '#lib/installed.ts';

describe('isLaunchPage', () => {
	it('is the page a window started at: nothing led to it, nothing to go back to', () => {
		expect(isLaunchPage('', 1)).toBe(true);
	});

	it('is not a page that was reached from another one', () => {
		// Client-side navigation from Settings: the referrer stays empty, the history grows.
		expect(isLaunchPage('', 2)).toBe(false);
		expect(isLaunchPage('', 7)).toBe(false);
		// A link followed into a new window.
		expect(isLaunchPage('http://localhost/settings', 1)).toBe(false);
	});
});
