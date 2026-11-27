// Keeps a page's data fresh while someone is looking at it. Browser only: call it from `onMount`.

import { refreshAll } from '$app/navigation';
import { resolve } from '$app/paths';

/** How long `/health` gets to answer before the server counts as out of reach. */
const HEALTH_TIMEOUT_MS = 5_000;

/** The pieces of the browser `autoRefresh` uses. Tests pass their own. */
export type RefreshEnvironment = {
	/** Is the page on screen (not a background tab, not behind the lock screen)? */
	isVisible: () => boolean;
	/**
	 * Calls `listener` whenever the person may have come back to the page: it was shown or
	 * hidden, its window got the focus, or it was put back on screen from the browser's
	 * back/forward cache. Returns how to stop.
	 */
	onVisibilityChange: (listener: () => void) => () => void;
	/** Does the server answer right now? Never rejects, and never takes long. */
	isReachable: () => Promise<boolean>;
	/** Runs the page's `load` functions again. */
	refresh: () => Promise<void>;
};

/**
 * Does `/health` answer with a success within `timeoutMs`? Never rejects. Without the time
 * limit, a request stalled on a bad connection would hold up every later refresh until the
 * browser gave up on it, which can take minutes.
 */
export async function isServerReachable(timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> {
	try {
		const response = await fetch(resolve('/health'), {
			cache: 'no-store',
			signal: AbortSignal.timeout(timeoutMs)
		});
		return response.ok;
	} catch {
		return false;
	}
}

/**
 * Calls `listener` on the events that can mean "the person is looking at this page again":
 * `visibilitychange` on the document (also fired when the page is hidden), and `focus` and
 * `pageshow` on the window. Coming back to a tab usually fires more than one of them. Returns
 * how to stop listening.
 */
export function onPageReturn(
	listener: () => void,
	page: { document: EventTarget; window: EventTarget } = { document, window }
): () => void {
	page.document.addEventListener('visibilitychange', listener);
	page.window.addEventListener('focus', listener);
	page.window.addEventListener('pageshow', listener);
	return () => {
		page.document.removeEventListener('visibilitychange', listener);
		page.window.removeEventListener('focus', listener);
		page.window.removeEventListener('pageshow', listener);
	};
}

const browser: RefreshEnvironment = {
	isVisible: () => document.visibilityState === 'visible',
	onVisibilityChange: (listener) => onPageReturn(listener),
	isReachable: () => isServerReachable(),
	refresh: refreshAll
};

/**
 * Runs the current page's `load` functions again every `intervalMs` while the page is visible,
 * and at once when the person comes back to it: the tab is shown again, its window regains the
 * focus, or the page returns from the back/forward cache. Returns the function that stops it, so:
 *
 * ```ts
 * onMount(() => autoRefresh(15_000));
 * ```
 *
 * It asks `/health` first (waiting 5 seconds at most) and refreshes only if that answers.
 * `refreshAll()` must not be called while the server cannot be reached: when its request fails,
 * SvelteKit falls back to loading the whole page again, and a phone without signal then shows the
 * browser's "no connection" page in place of what was on screen. With the check, a phone that is
 * offline keeps its page and catches up at the next turn after the connection is back.
 *
 * One refresh runs at a time; a turn that comes while another is still running is skipped. That
 * is also what makes the several events of one return to the page a single refresh.
 */
export function autoRefresh(intervalMs: number, env: RefreshEnvironment = browser): () => void {
	let running = false;
	let stopped = false;

	async function turn(): Promise<void> {
		if (running || stopped || !env.isVisible()) return;
		running = true;
		try {
			// Checked again after the wait: the page may have been hidden or left in the meantime.
			if ((await env.isReachable()) && !stopped && env.isVisible()) await env.refresh();
		} catch (error) {
			// The page stays as it is and the next turn tries again.
			console.warn('Refreshing the page failed:', error);
		} finally {
			running = false;
		}
	}

	const timer = setInterval(() => void turn(), intervalMs);
	const stopListening = env.onVisibilityChange(() => void turn());
	return () => {
		stopped = true;
		clearInterval(timer);
		stopListening();
	};
}
