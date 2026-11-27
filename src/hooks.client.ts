import { startPushSync } from '#lib/push/client.ts';

/**
 * Runs once when the app starts in a browser. SvelteKit waits for this before it starts the
 * page, so nothing here is awaited.
 *
 * Every time the app opens, a browser with notifications on sends its subscription to the server
 * again: iPhones drop and change subscriptions without telling the page. It never asks for
 * permission and does nothing where notifications are off (see `refreshSubscription`).
 */
export function init(): void {
	startPushSync();
}
