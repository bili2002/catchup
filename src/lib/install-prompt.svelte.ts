// Chrome and Edge (Android and desktop) announce that the page can be installed with one
// `beforeinstallprompt` event per page load, usually seconds after it and long before anybody
// reaches the install guide. The layout starts the watch below when the app starts; the guide
// reads `installPrompt` later.

/** The event, as far as it is used here. It is not in TypeScript's DOM types. */
type BeforeInstallPromptEvent = Event & { prompt(): Promise<unknown> };

export const installPrompt = $state({
	/** The browser has offered its install prompt and it has not been shown yet. */
	available: false,
	/** The browser said the app was installed while this page was open. */
	installed: false,
	/** Why the last tap on the button opened nothing, for the person who tapped; else `''`. */
	failure: ''
});

let pending: BeforeInstallPromptEvent | null = null;
let opening = false;

/** Starts listening. Call once, from the layout, in the browser. Returns the way to stop. */
export function watchInstallPrompt(): () => void {
	const onOffer = (event: Event) => {
		// Keeps Chrome's own banner away; the guide's button opens the prompt instead.
		event.preventDefault();
		pending = event as BeforeInstallPromptEvent;
		installPrompt.available = true;
		installPrompt.failure = '';
	};
	const onInstalled = () => {
		pending = null;
		installPrompt.available = false;
		installPrompt.installed = true;
		installPrompt.failure = '';
	};
	window.addEventListener('beforeinstallprompt', onOffer);
	window.addEventListener('appinstalled', onInstalled);
	return () => {
		window.removeEventListener('beforeinstallprompt', onOffer);
		window.removeEventListener('appinstalled', onInstalled);
	};
}

/**
 * Opens the browser's install prompt, which must happen inside a tap. A prompt that opened can
 * be shown once: after it, `available` is false until the browser offers again (on a later page
 * load). If the browser refuses to open it, the offer is kept, so the button stays, and
 * `failure` says why nothing happened. Never rejects.
 */
export async function promptInstall(): Promise<void> {
	const event = pending;
	// A second tap while the first is still opening the prompt would only be refused.
	if (!event || opening) return;
	opening = true;
	installPrompt.failure = '';
	try {
		await event.prompt();
		pending = null;
		installPrompt.available = false;
	} catch (error) {
		const cause = error instanceof Error && error.message ? error.message : String(error);
		installPrompt.failure = `Your browser didn't open its install window (${cause}). Tap the button again, or use "Add to Home screen" or "Install" in the browser's menu.`;
	} finally {
		opening = false;
	}
}
