import { describe, expect, it } from 'vitest';
import { isSafariOnMacOrIpad, needsManifestCode, platformOf } from '#lib/platform.ts';

const IPHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1';
const IPAD_AS_IPAD =
	'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
/** Safari on a Mac, and Safari on an iPad in desktop mode (its default): the same string. */
const MAC_SAFARI =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
// The other browsers on an iPad in desktop mode: a "Mac", with the iOS names of the browsers.
const IPAD_DESKTOP_CHROME =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Version/18.5 Safari/605.1.15';
const IPAD_DESKTOP_EDGE =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/140.0.0.0 Version/18.5 Safari/605.1.15';
const IPAD_DESKTOP_FIREFOX =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/143.0 Safari/605.1.15';
// The same browsers on a real Mac.
const MAC_CHROME =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const MAC_EDGE =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0';
const MAC_FIREFOX =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:143.0) Gecko/20100101 Firefox/143.0';
const ANDROID =
	'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const WINDOWS =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const LINUX_FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';

const IPAD_DESKTOP_MODE = [
	MAC_SAFARI,
	IPAD_DESKTOP_CHROME,
	IPAD_DESKTOP_EDGE,
	IPAD_DESKTOP_FIREFOX
];
const OTHER_BROWSERS_ON_A_MAC = [MAC_CHROME, MAC_EDGE, MAC_FIREFOX];

describe('platformOf', () => {
	it('tells iPhones and iPads, Android and everything else apart', () => {
		expect(platformOf(IPHONE)).toBe('ios');
		expect(platformOf(IPHONE_CHROME)).toBe('ios');
		expect(platformOf(IPAD_AS_IPAD)).toBe('ios');
		expect(platformOf(ANDROID)).toBe('android');
		expect(platformOf(WINDOWS)).toBe('desktop');
		expect(platformOf(LINUX_FIREFOX)).toBe('desktop');
		expect(platformOf(null)).toBe('desktop');
		expect(platformOf('')).toBe('desktop');
	});

	it('takes a "Mac" with a touch screen for the iPad it is', () => {
		for (const ua of [...IPAD_DESKTOP_MODE, ...OTHER_BROWSERS_ON_A_MAC]) {
			expect(platformOf(ua)).toBe('desktop');
			expect(platformOf(ua, 0)).toBe('desktop');
		}
		for (const ua of IPAD_DESKTOP_MODE) expect(platformOf(ua, 5)).toBe('ios');
		// A touch-screen Windows laptop stays what it is.
		expect(platformOf(WINDOWS, 10)).toBe('desktop');
	});
});

describe('needsManifestCode', () => {
	it('is true wherever a Home Screen app may start without the browser’s cookies', () => {
		for (const ua of [IPHONE, IPHONE_CHROME, IPAD_AS_IPAD, ...IPAD_DESKTOP_MODE]) {
			expect(needsManifestCode(ua), ua).toBe(true);
		}
	});

	it('is false for Chrome, Edge and Firefox on a real Mac: what they install shares their cookies', () => {
		for (const ua of OTHER_BROWSERS_ON_A_MAC) expect(needsManifestCode(ua), ua).toBe(false);
	});

	it('is false everywhere else, and for no User-Agent at all', () => {
		for (const ua of [ANDROID, WINDOWS, LINUX_FIREFOX, '', null, undefined]) {
			expect(needsManifestCode(ua), String(ua)).toBe(false);
		}
	});
});

describe('isSafariOnMacOrIpad', () => {
	it('is the "Mac" that may be Safari on a Mac or an iPad in desktop mode, and nothing else', () => {
		for (const ua of IPAD_DESKTOP_MODE) expect(isSafariOnMacOrIpad(ua), ua).toBe(true);
		for (const ua of [...OTHER_BROWSERS_ON_A_MAC, IPHONE, IPAD_AS_IPAD, ANDROID, WINDOWS, null]) {
			expect(isSafariOnMacOrIpad(ua), String(ua)).toBe(false);
		}
	});
});
