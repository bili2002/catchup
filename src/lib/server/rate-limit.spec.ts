import { beforeEach, describe, expect, it } from 'vitest';
import { allow, resetRateLimits } from '#lib/server/rate-limit.ts';

const MINUTE = 60 * 1000;

describe('allow', () => {
	beforeEach(() => resetRateLimits());

	it('allows `limit` attempts in a window, then refuses', () => {
		const results = Array.from({ length: 5 }, (_, i) => allow('join:a', 3, 10 * MINUTE, 1000 + i));
		expect(results).toEqual([true, true, true, false, false]);
	});

	it('starts afresh once the window has passed', () => {
		for (let i = 0; i < 4; i++) allow('join:a', 3, 10 * MINUTE, 0);
		expect(allow('join:a', 3, 10 * MINUTE, 10 * MINUTE - 1)).toBe(false);
		expect(allow('join:a', 3, 10 * MINUTE, 10 * MINUTE)).toBe(true);
	});

	it('counts each key on its own', () => {
		expect(allow('join:a', 1, MINUTE, 0)).toBe(true);
		expect(allow('join:a', 1, MINUTE, 0)).toBe(false);
		expect(allow('join:b', 1, MINUTE, 0)).toBe(true);
		expect(allow('code:a', 1, MINUTE, 0)).toBe(true);
	});

	it('refuses everything when the limit is zero', () => {
		expect(allow('join:a', 0, MINUTE, 0)).toBe(false);
	});

	it('forgets expired keys instead of growing for ever, and keeps live ones', () => {
		allow('live', 1, 60 * MINUTE, 0);
		for (let i = 0; i < 6000; i++) allow(`old:${i}`, 1, MINUTE, 0);
		allow('trigger', 1, MINUTE, 2 * MINUTE);
		expect(allow('old:1', 1, MINUTE, 2 * MINUTE)).toBe(true);
		expect(allow('live', 1, 60 * MINUTE, 2 * MINUTE)).toBe(false);
	});
});
