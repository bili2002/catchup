import { describe, expect, it } from 'vitest';
import {
	busy,
	HASHES_AT_ONCE,
	HASHES_WAITING,
	withHashSlot
} from '#lib/server/accounts/hash-gate.ts';

/** A job that finishes when the test says so, and records when it was started. */
function job(started: string[], name: string) {
	let finish!: (value: string) => void;
	let fail!: (error: Error) => void;
	const done = new Promise<string>((resolve, reject) => {
		finish = resolve;
		fail = reject;
	});
	const result = withHashSlot(() => {
		started.push(name);
		return done;
	});
	return { name, result, finish: () => finish(name), fail: () => fail(new Error(name)) };
}

/** Lets everything that is ready to run, run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('withHashSlot', () => {
	it('runs two at once, keeps eight waiting, and refuses the rest at once', async () => {
		const started: string[] = [];
		const jobs = Array.from({ length: 12 }, (_, i) => job(started, `job ${i}`));
		await settle();

		expect(HASHES_AT_ONCE).toBe(2);
		expect(HASHES_WAITING).toBe(8);
		expect(started).toEqual(['job 0', 'job 1']);
		// The eleventh and twelfth were turned away without waiting and without being started.
		await expect(jobs[10].result).resolves.toEqual({ ran: false });
		await expect(jobs[11].result).resolves.toEqual({ ran: false });

		// Each one that finishes lets in the one that has waited longest; never more than two.
		for (let i = 0; i < 10; i++) {
			jobs[i].finish();
			await expect(jobs[i].result).resolves.toEqual({ ran: true, value: `job ${i}` });
			await settle();
			expect(started).toHaveLength(Math.min(i + 3, 10));
		}
		expect(started).toEqual(jobs.slice(0, 10).map(({ name }) => name));
	});

	it('takes new work again once the queue has room, and is empty after everything finished', async () => {
		const started: string[] = [];
		const first = Array.from({ length: 10 }, (_, i) => job(started, `first ${i}`));
		await settle();
		await expect(job(started, 'turned away').result).resolves.toEqual({ ran: false });

		first[0].finish();
		await settle();
		// One left the queue for a slot: there is room for one more to wait.
		const late = job(started, 'late');
		await settle();
		expect(started).not.toContain('late');
		await expect(job(started, 'turned away too').result).resolves.toEqual({ ran: false });

		for (const one of first.slice(1)) one.finish();
		await settle();
		late.finish();
		await expect(late.result).resolves.toEqual({ ran: true, value: 'late' });

		// Both slots are free again: two start at once.
		const again = [job(started, 'again 0'), job(started, 'again 1')];
		await settle();
		expect(started.slice(-2)).toEqual(['again 0', 'again 1']);
		for (const one of again) one.finish();
		await Promise.all(again.map(({ result }) => result));
	});

	it('frees the slot of a job that failed, and passes the failure on', async () => {
		const started: string[] = [];
		const failing = [job(started, 'fails 0'), job(started, 'fails 1')];
		const waiting = job(started, 'waiting');
		await settle();
		expect(started).toEqual(['fails 0', 'fails 1']);

		failing[0].fail();
		await expect(failing[0].result).rejects.toThrow('fails 0');
		await settle();
		expect(started).toEqual(['fails 0', 'fails 1', 'waiting']);

		failing[1].fail();
		await expect(failing[1].result).rejects.toThrow('fails 1');
		waiting.finish();
		await expect(waiting.result).resolves.toEqual({ ran: true, value: 'waiting' });

		const after = [job(started, 'after 0'), job(started, 'after 1')];
		await settle();
		expect(started.slice(-2)).toEqual(['after 0', 'after 1']);
		for (const one of after) one.finish();
		await Promise.all(after.map(({ result }) => result));
	});
});

describe('busy', () => {
	it('is the refusal a person sees when no slot could be had', () => {
		expect(busy()).toEqual({
			ok: false,
			error: { code: 'refused', message: 'Catchup is busy right now. Try again in a moment.' }
		});
	});
});
