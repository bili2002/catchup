// What kind of device a browser says it is, from its User-Agent. Good enough to choose which
// install steps to show first and where a Home Screen app needs its identity carried over; never
// used to refuse anything.

export type Platform = 'ios' | 'android' | 'desktop';

const IOS = /\b(iPhone|iPad|iPod)\b/;
const ANDROID = /\bAndroid\b/;
const MAC = /\bMacintosh\b/;
/**
 * Chrome, Edge and Firefox as they name themselves on a real Mac. On an iPad in desktop mode
 * they are `CriOS/`, `EdgiOS/` and `FxiOS/` instead, which these do not match.
 */
const OTHER_BROWSER_ON_MAC = /\b(Chrome|Edg|Firefox)\//;

/**
 * `'ios'` for an iPhone, iPod or an iPad that says so, `'android'`, else `'desktop'`.
 *
 * An iPad asks for desktop sites by default and then calls itself a Mac: the server cannot tell
 * those two apart. In the browser, pass `navigator.maxTouchPoints`: a "Mac" with a touch screen
 * is an iPad.
 */
export function platformOf(userAgent: string | null | undefined, maxTouchPoints = 0): Platform {
	const ua = userAgent ?? '';
	if (IOS.test(ua)) return 'ios';
	if (ANDROID.test(ua)) return 'android';
	if (MAC.test(ua) && maxTouchPoints > 1) return 'ios';
	return 'desktop';
}

/**
 * Safari on a Mac, or any browser on an iPad in desktop mode: by the User-Agent alone the two
 * are one. (`platformOf` with `maxTouchPoints` tells them apart in the browser.)
 */
export function isSafariOnMacOrIpad(userAgent: string | null | undefined): boolean {
	const ua = userAgent ?? '';
	return MAC.test(ua) && !IOS.test(ua) && !OTHER_BROWSER_ON_MAC.test(ua);
}

/**
 * Whether an app installed from this browser may start with storage of its own, signed out, so
 * that the page's manifest address has to carry a sign-in code: an iPhone, iPod or iPad
 * (including an iPad calling itself a Mac, and so Safari on a real Mac too, which looks the
 * same). Chrome, Edge and Firefox on a Mac are not among them: like every browser elsewhere,
 * what they install shares their cookies and opens signed in.
 */
export function needsManifestCode(userAgent: string | null | undefined): boolean {
	return IOS.test(userAgent ?? '') || isSafariOnMacOrIpad(userAgent);
}
