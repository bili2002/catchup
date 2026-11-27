// Whether the page is running as an installed app (opened from the Home Screen or the Dock, in
// its own window) and not in a browser tab. Browser only: call these from `onMount` or a handler.
//
// In CSS the same test is `@media (display-mode: standalone)`, which also works before the
// page's scripts have started.

/** True when the page was opened as an installed app. */
export function isInstalled(): boolean {
	return (
		window.matchMedia('(display-mode: standalone)').matches ||
		// Older iPhones, for a page added to the Home Screen without reading its manifest.
		(navigator as Navigator & { standalone?: boolean }).standalone === true
	);
}

/**
 * True when this page is where the window started: nothing led here and there is nothing to go
 * back to. In an installed app, that is the page the app was launched at.
 */
export function isLaunchPage(
	referrer: string = document.referrer,
	historyLength: number = history.length
): boolean {
	return referrer === '' && historyLength <= 1;
}
