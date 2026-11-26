import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autoRefresh, type RefreshEnvironment } from './auto-refresh.ts';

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
