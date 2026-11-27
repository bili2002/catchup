// Chrome and Edge (Android and desktop) announce that the page can be installed with one
// `beforeinstallprompt` event per page load, usually seconds after it and long before anybody
// reaches the install guide. The layout starts the watch below when the app starts; the guide
// reads `installPrompt` later.

/** The event, as far as it is used here. It is not in TypeScript's DOM types. */
type BeforeInstallPromptEvent = Event & {
	prompt(): Promise<unknown>;
	userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

export const installPrompt = $state({
	/** The browser has offered its install prompt and it has not been used yet. */
	available: false,
	/** The browser said the app was installed while this page was open. */
	installed: false
});

let pending: BeforeInstallPromptEvent | null = null;

/** Starts listening. Call once, from the layout, in the browser. Returns the way to stop. */
export function watchInstallPrompt(): () => void {
	const onOffer = (event: Event) => {
		// Keeps Chrome's own banner away; the guide's button opens the prompt instead.
		event.preventDefault();
		pending = event as BeforeInstallPromptEvent;
		installPrompt.available = true;
	};
	const onInstalled = () => {
		pending = null;
		installPrompt.available = false;
		installPrompt.installed = true;
	};
	window.addEventListener('beforeinstallprompt', onOffer);
	window.addEventListener('appinstalled', onInstalled);
	return () => {
		window.removeEventListener('beforeinstallprompt', onOffer);
		window.removeEventListener('appinstalled', onInstalled);
	};
}

/**
 * Opens the browser's install prompt, which must happen inside a tap. A prompt can be shown
 * once: after it, `available` is false until the browser offers again (on a later page load).
 */
export async function promptInstall(): Promise<void> {
	const event = pending;
	if (!event) return;
	pending = null;
	installPrompt.available = false;
	await event.prompt();
}
