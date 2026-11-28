import type { ActionResult } from '$app/forms';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enhanceInPlace, undeliveredMessage } from './enhance-in-place.ts';

describe('undeliveredMessage', () => {
	it('says the phone is offline, whatever the error holds', () => {
		expect(undeliveredMessage({ message: 'Internal Error' }, false)).toBe(
			"You're offline, so nothing was changed. Tap again in a moment."
		);
		expect(undeliveredMessage({ message: 'Bad Gateway' }, false, "the call isn't yours yet")).toBe(
			"You're offline, so the call isn't yours yet. Tap again in a moment."
		);
	});

	it('says the server did not answer when online and no cause is known', () => {
		const expected = "Catchup didn't answer, so the call isn't yours yet. Tap again in a moment.";

		// What SvelteKit's client makes of a request that failed.
		expect(
			undeliveredMessage(
				{ status: 500, message: 'Internal Error' },
				true,
				"the call isn't yours yet"
			)
		).toBe(expected);
		expect(undeliveredMessage({}, true, "the call isn't yours yet")).toBe(expected);
		expect(undeliveredMessage(undefined, true, "the call isn't yours yet")).toBe(expected);
		expect(undeliveredMessage({ message: 42 }, true, "the call isn't yours yet")).toBe(expected);
	});

	it('gives the server’s own reason when it refused the request before the action ran', () => {
		expect(
			undeliveredMessage(
				{ status: 403, message: 'Cross-site POST form submissions are forbidden' },
				true,
				"the call isn't yours yet"
			)
		).toBe("Cross-site POST form submissions are forbidden, so the call isn't yours yet.");
		expect(undeliveredMessage({ status: 429, message: 'Too Many Requests' }, true)).toBe(
			'Too Many Requests, so nothing was changed.'
		);
	});
});

describe('enhanceInPlace', () => {
	afterEach(() => vi.unstubAllGlobals());

	/** One post through the helper, answered with `result`. */
	async function post(result: ActionResult, online = true) {
		vi.stubGlobal('navigator', { onLine: online });
		const calls: string[] = [];
		const update = vi.fn(() => {
			calls.push('update');
			return Promise.resolve();
		});
		const submit = enhanceInPlace({
			onfailure: (message) => calls.push(`failure:${message}`),
			onsending: (sending) => calls.push(`sending:${sending}`),
			ondone: (done) => calls.push(`done:${done.type}`),
			unchanged: "the call isn't yours yet"
		});

		const answered = await submit({} as Parameters<typeof submit>[0]);
		if (!answered) throw new Error('enhanceInPlace must answer the post itself');
		const started = [...calls];
		await answered({ result, update } as unknown as Parameters<typeof answered>[0]);
		return { started, calls: calls.slice(started.length), update };
	}

	it('marks the post as under way and clears the last failure when it starts', async () => {
		const { started } = await post({ type: 'redirect', status: 303, location: '/slots/a' });

		expect(started).toEqual(['sending:true', 'failure:']);
	});

	it('applies a result the action produced, as enhance does by itself', async () => {
		for (const result of [
			{ type: 'redirect', status: 303, location: '/slots/a' },
			{ type: 'success', status: 200, location: '/friends' },
			{ type: 'failure', status: 400, location: '/settings' }
		] satisfies ActionResult[]) {
			const { calls } = await post(result);

			expect(calls).toEqual(['update', `done:${result.type}`, 'sending:false']);
		}
	});

	it('leaves an error the action itself raised to the error page, with its cause', async () => {
		const { calls } = await post({
			type: 'error',
			status: 500,
			error: { status: 500, message: 'Something broke on our side (ref ABC123)' }
		});

		expect(calls).toEqual(['update', 'done:error', 'sending:false']);
	});

	it('keeps the page and says why when the request never got an answer', async () => {
		// What SvelteKit's client makes of a request that failed: no `status` on the result itself.
		const failed: ActionResult = {
			type: 'error',
			error: { status: 500, message: 'Internal Error' }
		};

		const offline = await post(failed, false);
		expect(offline.update).not.toHaveBeenCalled();
		expect(offline.calls).toEqual([
			"failure:You're offline, so the call isn't yours yet. Tap again in a moment.",
			'sending:false'
		]);

		const online = await post(failed, true);
		expect(online.update).not.toHaveBeenCalled();
		expect(online.calls).toEqual([
			"failure:Catchup didn't answer, so the call isn't yours yet. Tap again in a moment.",
			'sending:false'
		]);
	});

	it('keeps the page and gives the real reason when the server refused the request', async () => {
		const { calls, update } = await post({
			type: 'error',
			error: { status: 403, message: 'Cross-site POST form submissions are forbidden' }
		});

		expect(update).not.toHaveBeenCalled();
		expect(calls).toEqual([
			"failure:Cross-site POST form submissions are forbidden, so the call isn't yours yet.",
			'sending:false'
		]);
	});

	it('drops a second post while the first is on its way, and takes the next one after it', async () => {
		vi.stubGlobal('navigator', { onLine: true });
		const sending: boolean[] = [];
		const submit = enhanceInPlace({ onfailure: () => {}, onsending: (now) => sending.push(now) });
		const input = () => {
			const cancel = vi.fn();
			return { cancel, input: { cancel } as unknown as Parameters<typeof submit>[0] };
		};

		const first = input();
		const answered = await submit(first.input);
		const second = input();
		const dropped = await submit(second.input);

		expect(first.cancel).not.toHaveBeenCalled();
		expect(second.cancel).toHaveBeenCalledOnce();
		expect(dropped).toBeUndefined();
		// The dropped tap changed nothing about what the page shows.
		expect(sending).toEqual([true]);

		if (!answered) throw new Error('enhanceInPlace must answer the post itself');
		await answered({
			result: { type: 'failure', status: 400 },
			update: () => Promise.resolve()
		} as unknown as Parameters<typeof answered>[0]);
		const third = input();
		expect(await submit(third.input)).toBeTypeOf('function');
		expect(third.cancel).not.toHaveBeenCalled();
		expect(sending).toEqual([true, false, true]);
	});

	it('takes the next post when telling the page that one had started threw: nothing was sent, so nothing is on its way', async () => {
		vi.stubGlobal('navigator', { onLine: true });
		const cause = new Error('the page could not be told');
		const sending: boolean[] = [];
		let broken = true;
		const submit = enhanceInPlace({
			onfailure: () => {},
			onsending: (now) => {
				if (broken && now) throw cause;
				sending.push(now);
			}
		});
		const input = () => {
			const cancel = vi.fn();
			return { cancel, input: { cancel } as unknown as Parameters<typeof submit>[0] };
		};

		const first = input();
		expect(() => submit(first.input)).toThrow(cause);

		broken = false;
		const second = input();
		expect(await submit(second.input)).toBeTypeOf('function');
		expect(second.cancel).not.toHaveBeenCalled();
		expect(sending).toEqual([false, true]);
	});

	it('takes the next post, and tells the page that none is on its way, when clearing the last failure threw', async () => {
		vi.stubGlobal('navigator', { onLine: true });
		const cause = new Error('the page could not be told');
		const sending: boolean[] = [];
		let broken = true;
		const submit = enhanceInPlace({
			onfailure: () => {
				if (broken) throw cause;
			},
			onsending: (now) => sending.push(now)
		});
		const input = () => {
			const cancel = vi.fn();
			return { cancel, input: { cancel } as unknown as Parameters<typeof submit>[0] };
		};

		expect(() => submit(input().input)).toThrow(cause);
		// A button that is `disabled` while its post is on its way is not left that way.
		expect(sending).toEqual([true, false]);

		broken = false;
		const second = input();
		expect(await submit(second.input)).toBeTypeOf('function');
		expect(second.cancel).not.toHaveBeenCalled();
		expect(sending).toEqual([true, false, true]);
	});

	it('lets the button go again even when applying the result throws', async () => {
		vi.stubGlobal('navigator', { onLine: true });
		const sending: boolean[] = [];
		const submit = enhanceInPlace({
			onfailure: () => {},
			onsending: (now) => sending.push(now)
		});
		const answered = await submit({} as Parameters<typeof submit>[0]);
		if (!answered) throw new Error('enhanceInPlace must answer the post itself');
		const cause = new Error('navigation failed');

		await expect(
			answered({
				result: { type: 'redirect', status: 303, location: '/slots/a' },
				update: () => Promise.reject(cause)
			} as unknown as Parameters<typeof answered>[0])
		).rejects.toBe(cause);

		expect(sending).toEqual([true, false]);
	});

	it('applies the result as asked, and hands `ondone` what the post carried', async () => {
		vi.stubGlobal('navigator', { onLine: true });
		const done: [string, FormDataEntryValue | null][] = [];
		const submit = enhanceInPlace({
			onfailure: () => {},
			update: { reset: false, refreshAll: true },
			ondone: (result, sent) => done.push([result.type, sent.get('displayName')])
		});
		const formData = new FormData();
		formData.set('displayName', 'Ana M');
		const answered = await submit({ formData } as unknown as Parameters<typeof submit>[0]);
		if (!answered) throw new Error('enhanceInPlace must answer the post itself');
		const update = vi.fn(() => Promise.resolve());

		await answered({
			result: { type: 'failure', status: 400 },
			update
		} as unknown as Parameters<typeof answered>[0]);

		expect(update).toHaveBeenCalledWith({ reset: false, refreshAll: true });
		expect(done).toEqual([['failure', 'Ana M']]);
	});

	it('applies the result as `enhance` does by itself when not asked otherwise', async () => {
		const { update } = await post({ type: 'success', status: 200, location: '/settings' });

		expect(update).toHaveBeenCalledWith(undefined);
	});

	describe('prepare', () => {
		type Input = Parameters<ReturnType<typeof enhanceInPlace>>[0];
		const input = (formData = new FormData()) => {
			const cancel = vi.fn();
			return { cancel, formData, input: { cancel, formData } as unknown as Input };
		};

		it('without it, answers the post at once, not through a promise: nothing changed', () => {
			vi.stubGlobal('navigator', { onLine: true });
			const submit = enhanceInPlace({ onfailure: () => {} });

			const answered = submit(input().input);

			expect(answered).toBeTypeOf('function');
			expect(answered).not.toBeInstanceOf(Promise);
		});

		it('sends the post once it is done, with what it added', async () => {
			vi.stubGlobal('navigator', { onLine: true });
			const calls: string[] = [];
			let finish!: (refusal: string | null) => void;
			const submit = enhanceInPlace({
				onfailure: (message) => calls.push(`failure:${message}`),
				onsending: (now) => calls.push(`sending:${now}`),
				prepare: (formData) => {
					calls.push('prepare');
					formData.set('altcha', 'the answer');
					return new Promise((resolve) => (finish = resolve));
				}
			});
			const first = input();

			const pending = submit(first.input);
			// Under way already: a second tap meanwhile is dropped.
			const second = input();
			expect(await submit(second.input)).toBeUndefined();
			expect(second.cancel).toHaveBeenCalledOnce();

			finish(null);
			expect(await pending).toBeTypeOf('function');
			expect(first.cancel).not.toHaveBeenCalled();
			expect(first.formData.get('altcha')).toBe('the answer');
			expect(calls).toEqual(['sending:true', 'failure:', 'prepare']);
		});

		it('sends nothing and says why when it answers a reason, and takes the next post', async () => {
			vi.stubGlobal('navigator', { onLine: true });
			const calls: string[] = [];
			let refusal: string | null = "Couldn't check this browser. Try again.";
			const submit = enhanceInPlace({
				onfailure: (message) => calls.push(`failure:${message}`),
				onsending: (now) => calls.push(`sending:${now}`),
				prepare: () => Promise.resolve(refusal)
			});
			const first = input();

			expect(await submit(first.input)).toBeUndefined();
			expect(first.cancel).toHaveBeenCalledOnce();
			expect(calls).toEqual([
				'sending:true',
				'failure:',
				'sending:false',
				"failure:Couldn't check this browser. Try again."
			]);

			refusal = null;
			const next = input();
			expect(await submit(next.input)).toBeTypeOf('function');
			expect(next.cancel).not.toHaveBeenCalled();
		});

		it('lets the button go again when it throws, and passes the error on', async () => {
			vi.stubGlobal('navigator', { onLine: true });
			const cause = new Error('the widget broke');
			const sending: boolean[] = [];
			let broken = true;
			const submit = enhanceInPlace({
				onfailure: () => {},
				onsending: (now) => sending.push(now),
				prepare: () => (broken ? Promise.reject(cause) : Promise.resolve(null))
			});

			await expect(submit(input().input)).rejects.toBe(cause);
			expect(sending).toEqual([true, false]);

			broken = false;
			expect(await submit(input().input)).toBeTypeOf('function');
		});
	});
});
