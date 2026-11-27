import { beforeEach, describe, expect, it } from 'vitest';
import { allow, resetRateLimits, spent } from '#lib/server/rate-limit.ts';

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

describe('spent', () => {
	beforeEach(() => resetRateLimits());

	it('says when a key has used its limit, without counting anything itself', () => {
		expect(spent('code:a', 2, 0)).toBe(false);
		expect(spent('code:a', 2, 0)).toBe(false);
		allow('code:a', 2, 10 * MINUTE, 0);
		expect(spent('code:a', 2, 1)).toBe(false);
		allow('code:a', 2, 10 * MINUTE, 2);
		expect(spent('code:a', 2, 3)).toBe(true);
		expect(spent('code:b', 2, 3)).toBe(false);
	});

	it('is over when the window that was counted in has passed', () => {
		allow('code:a', 1, 10 * MINUTE, 0);
		expect(spent('code:a', 1, 10 * MINUTE - 1)).toBe(true);
		expect(spent('code:a', 1, 10 * MINUTE)).toBe(false);
	});

	it('is always spent when the limit is zero', () => {
		expect(spent('code:a', 0, 0)).toBe(true);
	});
});
