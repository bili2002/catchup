// The service worker: shows a notification for every push, and opens the right page when one is
// tapped. That is all it does. There is no `fetch` handler and no cache: Catchup does not work
// offline, and a page always comes from the server.
//
// EVERY push ends in a notification, whatever is in it. An iPhone takes the subscription away
// from an app that receives pushes and shows nothing, so a payload that cannot be read gets a
// plain "Something changed" one rather than silence.

import { pushRefused, pushShown, readPayload, siteUrl } from '#lib/push/payload.ts';

const worker = self as unknown as ServiceWorkerGlobalScope;

// A new version takes over at once: there is nothing cached that an open page could depend on.
worker.addEventListener('install', () => {
	void worker.skipWaiting();
});
worker.addEventListener('activate', (event) => {
	event.waitUntil(worker.clients.claim());
});

/** Every window of the app, also one opened before this worker took control. */
function openWindows(): Promise<readonly WindowClient[]> {
	return worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
}

async function show(data: PushMessageData | null): Promise<void> {
	let sent: unknown = null;
	try {
		sent = data?.json();
	} catch {
		// Not JSON: `readPayload` answers with the fallback.
	}
	const { title, body, tag, url } = readPayload(sent);

	let ack = pushShown(tag);
	try {
		await worker.registration.showNotification(title, {
			body,
			tag,
			icon: new URL('icons/icon-192.png', worker.registration.scope).href,
			data: { url },
			// A later notification about the same slot replaces the earlier one, and must still buzz:
			// "Bob can't make it" in the place of "Bob will call you" is news. (Not in TypeScript's
			// types; browsers that do not know it ignore it.)
			renotify: true
		} as NotificationOptions);
	} catch (error) {
		// Permission was taken back, most likely. Nothing can be shown; an open page can be told.
		ack = pushRefused(tag, error);
	}
	// The notifications screen waits for this after "Send a test notification".
	for (const client of await openWindows()) client.postMessage(ack);
}

worker.addEventListener('push', (event) => {
	event.waitUntil(show(event.data));
});

/**
 * Brings the app to the front at `target`: a window already there is focused; else an open
 * window is sent there and focused; else a new one is opened.
 */
async function open(target: URL): Promise<void> {
	const windows = await openWindows();
	try {
		const there = windows.find((client) => {
			const at = new URL(client.url);
			return at.pathname === target.pathname && at.search === target.search;
		});
		if (there) {
			await there.focus();
			return;
		}
		if (windows.length > 0) {
			// Refused for a window this worker does not control, and by some browsers always.
			const moved = await windows[0].navigate(target.href);
			await (moved ?? windows[0]).focus();
			return;
		}
	} catch {
		// Fall through to a new window.
	}
	await worker.clients.openWindow(target.href);
}

worker.addEventListener('notificationclick', (event) => {
	event.notification.close();
	const data: unknown = event.notification.data;
	const url = typeof data === 'object' && data !== null && 'url' in data ? data.url : null;
	// Only ever a page of this site: `siteUrl` answers with the home page for anything else.
	event.waitUntil(open(siteUrl(url, worker.location.origin)));
});
