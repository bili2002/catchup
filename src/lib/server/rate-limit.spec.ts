import { beforeEach, describe, expect, it } from 'vitest';
import { allow, countRateLimitKeys, resetRateLimits, spent } from '#lib/server/rate-limit.ts';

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

describe('sweeping', () => {
	beforeEach(() => resetRateLimits());

	/** `count` keys whose windows all end a millisecond after `now`. */
	function fill(prefix: string, count: number, now: number): void {
		for (let i = 0; i < count; i++) allow(`${prefix}:${i}`, 1, 1, now);
	}

	it('reads the whole map at most once a minute, however full it is', () => {
		// More keys than the mark, all of them over a millisecond later. Passing the mark swept
		// once, at time 0, when none of them was over yet.
		fill('old', 6000, 0);
		expect(countRateLimitKeys()).toBe(6000);

		for (let i = 0; i < 100; i++) allow(`later:${i}`, 1, 10 * MINUTE, 1000 + i);
		// Every old key is long over, and none of those hundred calls read the map to find out.
		expect(countRateLimitKeys()).toBe(6000 + 100);
		allow('nearly a minute on', 1, 10 * MINUTE, MINUTE - 1);
		expect(countRateLimitKeys()).toBe(6000 + 101);

		// A minute after the last sweep, the next call does.
		allow('a minute on', 1, 10 * MINUTE, MINUTE);
		expect(countRateLimitKeys()).toBe(102);
	});

	it('gives the same answers whether or not expired keys have been swept yet', () => {
		fill('old', 6000, 0);
		allow('counted', 2, 10, 20);
		allow('counted', 2, 10, 21);
		expect(spent('counted', 2, 25)).toBe(true);
		expect(allow('old:5', 1, 1, 0)).toBe(false);

		// Their windows are over; the keys are still held, because nothing has swept since.
		expect(countRateLimitKeys()).toBe(6001);
		expect(spent('counted', 2, 30)).toBe(false);
		expect(spent('old:5', 1, 30)).toBe(false);
		expect(allow('counted', 2, 10, 30)).toBe(true);
		expect(allow('counted', 2, 10, 31)).toBe(true);
		expect(allow('counted', 2, 10, 32)).toBe(false);
		expect(allow('old:5', 1, 1, 33)).toBe(true);
		expect(countRateLimitKeys()).toBe(6001);

		// And after the sweep that removes the rest, the live ones answer as before.
		allow('a minute on', 1, MINUTE, MINUTE);
		expect(countRateLimitKeys()).toBe(1);
		expect(allow('counted', 2, 10, MINUTE)).toBe(true);
	});

	it('does not sweep at all below the mark', () => {
		fill('few', 5000, 0);
		allow('later', 1, MINUTE, 10 * MINUTE);
		expect(countRateLimitKeys()).toBe(5001);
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
