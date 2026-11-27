import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	autoRefresh,
	isServerReachable,
	onPageReturn,
	type RefreshEnvironment
} from './auto-refresh.ts';

// The helper's own browser wiring (document, fetch, SvelteKit's router) is covered by the slot
// page's browser tests. Here: when it refreshes and when it must not.
vi.mock('$app/navigation', () => ({ refreshAll: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));

const INTERVAL = 15_000;

/** A page that can be shown, hidden and cut off, and counts how often it was refreshed. */
function fakePage(start: { visible?: boolean; reachable?: boolean } = {}) {
	const state = { visible: start.visible ?? true, reachable: start.reachable ?? true };
	let listeners: (() => void)[] = [];
	const refresh = vi.fn(() => Promise.resolve());
	const isReachable = vi.fn(() => Promise.resolve(state.reachable));
	const env: RefreshEnvironment = {
		isVisible: () => state.visible,
		onVisibilityChange: (listener) => {
			listeners.push(listener);
			return () => {
				listeners = listeners.filter((other) => other !== listener);
			};
		},
		isReachable,
		refresh
	};
	return {
		env,
		state,
		refresh,
		isReachable,
		listening: () => listeners.length,
		show(visible: boolean) {
			state.visible = visible;
			for (const listener of listeners) listener();
		}
	};
}

describe('autoRefresh', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('refreshes once per interval while the page is visible, and not before', async () => {
		const page = fakePage();
		const stop = autoRefresh(INTERVAL, page.env);

		await vi.advanceTimersByTimeAsync(INTERVAL - 1);
		expect(page.refresh).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(page.refresh).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(2 * INTERVAL);
		expect(page.refresh).toHaveBeenCalledTimes(3);
		stop();
	});

	it('does nothing while the page is hidden, not even asking the server', async () => {
		const page = fakePage({ visible: false });
		const stop = autoRefresh(INTERVAL, page.env);

		await vi.advanceTimersByTimeAsync(3 * INTERVAL);

		expect(page.isReachable).not.toHaveBeenCalled();
		expect(page.refresh).not.toHaveBeenCalled();
		stop();
	});

	it('refreshes at once when the page becomes visible again', async () => {
		const page = fakePage({ visible: false });
		const stop = autoRefresh(INTERVAL, page.env);
		await vi.advanceTimersByTimeAsync(INTERVAL + 1000);

		page.show(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(page.refresh).toHaveBeenCalledTimes(1);

		// Being hidden is not a reason to refresh.
		page.show(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(page.refresh).toHaveBeenCalledTimes(1);
		stop();
	});

	it('never refreshes while the server cannot be reached, and catches up afterwards', async () => {
		const page = fakePage({ reachable: false });
		const stop = autoRefresh(INTERVAL, page.env);

		await vi.advanceTimersByTimeAsync(3 * INTERVAL);
		expect(page.isReachable).toHaveBeenCalledTimes(3);
		expect(page.refresh).not.toHaveBeenCalled();

		page.state.reachable = true;
		await vi.advanceTimersByTimeAsync(INTERVAL);
		expect(page.refresh).toHaveBeenCalledTimes(1);
		stop();
	});

	it('does not refresh a page that was hidden while the server was being asked', async () => {
		const page = fakePage();
		let answer: (reachable: boolean) => void = () => {};
		page.isReachable.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
		const stop = autoRefresh(INTERVAL, page.env);
		await vi.advanceTimersByTimeAsync(INTERVAL);

		page.state.visible = false;
		answer(true);
		await vi.advanceTimersByTimeAsync(0);

		expect(page.refresh).not.toHaveBeenCalled();
		stop();
	});

	it('runs one refresh at a time: a turn that comes during another is skipped', async () => {
		const page = fakePage();
		let finish: () => void = () => {};
		page.refresh.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
		const stop = autoRefresh(INTERVAL, page.env);

		await vi.advanceTimersByTimeAsync(3 * INTERVAL);
		expect(page.refresh).toHaveBeenCalledTimes(1);

		finish();
		await vi.advanceTimersByTimeAsync(INTERVAL);
		expect(page.refresh).toHaveBeenCalledTimes(2);
		stop();
	});

	it('asks the server once while that question hangs, and carries on when it is answered', async () => {
		const page = fakePage();
		let answer: (reachable: boolean) => void = () => {};
		page.isReachable.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
		const stop = autoRefresh(INTERVAL, page.env);

		// Three turns of the timer and a return to the page, all while the first is unanswered.
		await vi.advanceTimersByTimeAsync(3 * INTERVAL);
		page.show(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(page.isReachable).toHaveBeenCalledTimes(1);
		expect(page.refresh).not.toHaveBeenCalled();

		// The real check gives up after 5 seconds and answers "no".
		answer(false);
		await vi.advanceTimersByTimeAsync(INTERVAL);
		expect(page.isReachable).toHaveBeenCalledTimes(2);
		expect(page.refresh).toHaveBeenCalledTimes(1);
		stop();
	});

	it('makes one refresh of the several events that one return to the page fires', async () => {
		const document = new EventTarget();
		const window = new EventTarget();
		const page = fakePage();
		const stop = autoRefresh(INTERVAL, {
			...page.env,
			onVisibilityChange: (listener) => onPageReturn(listener, { document, window })
		});

		document.dispatchEvent(new Event('visibilitychange'));
		window.dispatchEvent(new Event('focus'));
		window.dispatchEvent(new Event('pageshow'));
		await vi.advanceTimersByTimeAsync(0);
		expect(page.refresh).toHaveBeenCalledTimes(1);

		// Each of them is enough by itself.
		window.dispatchEvent(new Event('focus'));
		await vi.advanceTimersByTimeAsync(0);
		expect(page.refresh).toHaveBeenCalledTimes(2);
		window.dispatchEvent(new Event('pageshow'));
		await vi.advanceTimersByTimeAsync(0);
		expect(page.refresh).toHaveBeenCalledTimes(3);

		// A window that gets the focus while its page is not on screen refreshes nothing.
		page.state.visible = false;
		window.dispatchEvent(new Event('focus'));
		await vi.advanceTimersByTimeAsync(0);
		expect(page.refresh).toHaveBeenCalledTimes(3);
		stop();
	});

	it('keeps going after a refresh that failed, and says why in the console', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const page = fakePage();
		const cause = new Error('load failed');
		page.refresh.mockImplementationOnce(() => Promise.reject(cause));
		const stop = autoRefresh(INTERVAL, page.env);

		await vi.advanceTimersByTimeAsync(INTERVAL);
		expect(warn).toHaveBeenCalledWith('Refreshing the page failed:', cause);

		await vi.advanceTimersByTimeAsync(INTERVAL);
		expect(page.refresh).toHaveBeenCalledTimes(2);
		stop();
	});

	it('stops for good: no timer, no listener, and a turn under way does not refresh', async () => {
		const page = fakePage();
		let answer: (reachable: boolean) => void = () => {};
		page.isReachable.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
		const stop = autoRefresh(INTERVAL, page.env);
		expect(page.listening()).toBe(1);
		await vi.advanceTimersByTimeAsync(INTERVAL);

		stop();
		answer(true);
		await vi.advanceTimersByTimeAsync(5 * INTERVAL);

		expect(page.listening()).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
		expect(page.refresh).not.toHaveBeenCalled();
	});
});

describe('onPageReturn', () => {
	it('listens for the page being shown, the window getting the focus and a return from the cache', () => {
		const document = new EventTarget();
		const window = new EventTarget();
		const listener = vi.fn();

		const stop = onPageReturn(listener, { document, window });
		document.dispatchEvent(new Event('visibilitychange'));
		window.dispatchEvent(new Event('focus'));
		window.dispatchEvent(new Event('pageshow'));
		expect(listener).toHaveBeenCalledTimes(3);

		stop();
		document.dispatchEvent(new Event('visibilitychange'));
		window.dispatchEvent(new Event('focus'));
		window.dispatchEvent(new Event('pageshow'));
		expect(listener).toHaveBeenCalledTimes(3);
	});
});

describe('isServerReachable', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('is true when /health answers with a success, asked afresh each time', async () => {
		const fetch = vi.fn((url: string, init: RequestInit) => {
			void url;
			void init;
			return Promise.resolve(new Response('{"ok":true}'));
		});
		vi.stubGlobal('fetch', fetch);

		expect(await isServerReachable()).toBe(true);
		expect(fetch).toHaveBeenCalledTimes(1);
		const [url, init] = fetch.mock.calls[0];
		expect(url).toBe('/health');
		expect(init.cache).toBe('no-store');
		expect(init.signal).toBeInstanceOf(AbortSignal);
	});

	it('is false when the server answers that it is not well', async () => {
		vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"ok":false}', { status: 503 })));

		expect(await isServerReachable()).toBe(false);
	});

	it('is false, not an error, when the request fails', async () => {
		vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));

		expect(await isServerReachable()).toBe(false);
	});

	it('gives up on a request that stalls, and answers false', async () => {
		// A connection that accepts the request and then says nothing, until it is called off.
		vi.stubGlobal(
			'fetch',
			(url: string, init: RequestInit) =>
				new Promise((resolve, reject) => {
					void resolve;
					init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
				})
		);
		const started = Date.now();

		expect(await isServerReachable(30)).toBe(false);
		expect(Date.now() - started).toBeLessThan(2000);
	});
});
