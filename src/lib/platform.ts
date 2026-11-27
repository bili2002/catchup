// What kind of device a browser says it is, from its User-Agent. Good enough to choose which
// install steps to show first and where a Home Screen app needs its identity carried over; never
// used to refuse anything.

export type Platform = 'ios' | 'android' | 'desktop';

const IOS = /\b(iPhone|iPad|iPod)\b/;
const ANDROID = /\bAndroid\b/;
const MAC = /\bMacintosh\b/;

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
 * Whether this may be a device whose Home Screen apps do not share the browser's cookies: an
 * iPhone, iPod or iPad, including an iPad calling itself a Mac (so every Mac counts). Everywhere
 * else an installed app opens already signed in.
 */
export function isAppleDevice(userAgent: string | null | undefined): boolean {
	const ua = userAgent ?? '';
	return IOS.test(ua) || MAC.test(ua);
}
