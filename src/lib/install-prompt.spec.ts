import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installPrompt, promptInstall, watchInstallPrompt } from '#lib/install-prompt.svelte.ts';

/** What the browser sends when the page can be installed. */
function offer(prompt = vi.fn(() => Promise.resolve())) {
	const event = new Event('beforeinstallprompt', { cancelable: true });
	return { event: Object.assign(event, { prompt }), prompt };
}

describe('the install prompt', () => {
	let stop: () => void;

	beforeEach(() => {
		vi.stubGlobal('window', new EventTarget());
		installPrompt.available = false;
		installPrompt.installed = false;
		installPrompt.failure = '';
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

	it('keeps the button and says why when the browser refuses to open the prompt', async () => {
		const prompt = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new DOMException('The prompt needs a user gesture', 'NotAllowedError'))
			.mockResolvedValue();
		window.dispatchEvent(offer(prompt).event);

		await expect(promptInstall()).resolves.toBeUndefined();

		expect(installPrompt.available).toBe(true);
		expect(installPrompt.failure).toBe(
			'Your browser didn\'t open its install window (The prompt needs a user gesture). Tap the button again, or use "Add to Home screen" or "Install" in the browser\'s menu.'
		);

		// The next tap tries the same offer again, and the reason goes once it opens.
		await promptInstall();
		expect(prompt).toHaveBeenCalledTimes(2);
		expect(installPrompt).toMatchObject({ available: false, failure: '' });
	});

	it('opens one prompt for two quick taps', async () => {
		let opened = () => {};
		const prompt = vi.fn(() => new Promise<void>((resolve) => (opened = resolve)));
		window.dispatchEvent(offer(prompt).event);

		const first = promptInstall();
		await promptInstall();
		opened();
		await first;

		expect(prompt).toHaveBeenCalledTimes(1);
		expect(installPrompt).toMatchObject({ available: false, failure: '' });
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
