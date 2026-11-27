import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installPrompt, promptInstall, watchInstallPrompt } from '#lib/install-prompt.svelte.ts';

/** What the browser sends when the page can be installed. */
function offer() {
	const event = new Event('beforeinstallprompt', { cancelable: true });
	const prompt = vi.fn(() => Promise.resolve());
	return { event: Object.assign(event, { prompt }), prompt };
}

describe('the install prompt', () => {
	let stop: () => void;

	beforeEach(() => {
		vi.stubGlobal('window', new EventTarget());
		installPrompt.available = false;
		installPrompt.installed = false;
		stop = watchInstallPrompt();
	});

	afterEach(() => {
		stop();
		vi.unstubAllGlobals();
	});

	it('keeps the offer for later, holds back the browser’s own banner, and opens it once', async () => {
		expect(installPrompt.available).toBe(false);
		const { event, prompt } = offer();

		window.dispatchEvent(event);

		expect(installPrompt.available).toBe(true);
		expect(event.defaultPrevented).toBe(true);
		expect(prompt).not.toHaveBeenCalled();

		await promptInstall();
		expect(prompt).toHaveBeenCalledTimes(1);
		expect(installPrompt.available).toBe(false);
		// A prompt can be shown once: a second tap does nothing.
		await promptInstall();
		expect(prompt).toHaveBeenCalledTimes(1);
	});

	it('does nothing when the browser never offered', async () => {
		await expect(promptInstall()).resolves.toBeUndefined();
		expect(installPrompt.available).toBe(false);
	});

	it('notes that the app was installed and withdraws the offer', async () => {
		const { event, prompt } = offer();
		window.dispatchEvent(event);

		window.dispatchEvent(new Event('appinstalled'));

		expect(installPrompt).toMatchObject({ available: false, installed: true });
		await promptInstall();
		expect(prompt).not.toHaveBeenCalled();
	});

	it('stops listening when told to', () => {
		stop();
		window.dispatchEvent(offer().event);
		expect(installPrompt.available).toBe(false);
	});
});
