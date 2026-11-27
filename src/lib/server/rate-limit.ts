// A small in-memory, fixed-window limiter. It lives in this one Node process: a restart forgets
// everything, which is acceptable for slowing down guesses at invite links and sign-in codes.

type Window = { startedAt: number; count: number; windowMs: number };

const windows = new Map<string, Window>();
/** Past this many keys, expired windows are swept so the map cannot grow without bound. */
const SWEEP_ABOVE = 5000;

function sweep(now: number): void {
	for (const [key, window] of windows) {
		if (now - window.startedAt >= window.windowMs) windows.delete(key);
	}
}

/**
 * Counts one attempt for `key` and says whether it is allowed: true for the first `limit` calls
 * in a window of `windowMs`, false after that until the window (which starts at the key's first
 * call) has passed. Put what is being limited in the key, e.g. `join:${address}`.
 */
export function allow(key: string, limit: number, windowMs: number, now: number): boolean {
	if (windows.size > SWEEP_ABOVE) sweep(now);
	const window = windows.get(key);
	if (!window || now - window.startedAt >= window.windowMs) {
		windows.set(key, { startedAt: now, count: 1, windowMs });
		return limit >= 1;
	}
	window.count += 1;
	return window.count <= limit;
}

/**
 * Whether `key` has used up `limit` attempts in its current window. Only looks: nothing is counted.
 * For a limit on wrong tries, where a try may be counted (with `allow`) only once it has turned
 * out wrong, and yet nothing at all may be tried once the limit is reached.
 */
export function spent(key: string, limit: number, now: number): boolean {
	const window = windows.get(key);
	if (!window || now - window.startedAt >= window.windowMs) return limit < 1;
	return window.count >= limit;
}

/** Forgets every count. For tests. */
export function resetRateLimits(): void {
	windows.clear();
}
