// How many password hashes this process works on at once.
//
// One hash takes about 128 MiB and a thread of Node's pool of four for about 0.4 s. Twelve at
// once stalled file reads for seconds when measured, so at most two run, eight more wait their
// turn, and anyone beyond that is told to try again.

import { err } from '#lib/server/result.ts';

export const HASHES_AT_ONCE = 2;
export const HASHES_WAITING = 8;

let running = 0;
const waiting: (() => void)[] = [];

/**
 * Runs `work` while holding one of the two slots, waiting for one (first come, first served) if
 * both are taken. `{ ran: false }` at once, with `work` never started, when eight are waiting
 * already. Everything a request hashes goes inside one call: verifying and then hashing again
 * takes one slot, not two turns in the queue.
 */
export async function withHashSlot<T>(
	work: () => Promise<T>
): Promise<{ ran: true; value: T } | { ran: false }> {
	if (running < HASHES_AT_ONCE) {
		running += 1;
	} else {
		if (waiting.length >= HASHES_WAITING) return { ran: false };
		// Resolved by a job that has finished, which hands its slot over: `running` stays as it is.
		await new Promise<void>((resolve) => waiting.push(resolve));
	}
	try {
		return { ran: true, value: await work() };
	} finally {
		const next = waiting.shift();
		if (next) next();
		else running -= 1;
	}
}

/** What a person is told when no slot could be had. Nothing was hashed, counted or written. */
export function busy() {
	return err('refused', 'Catchup is busy right now. Try again in a moment.');
}
