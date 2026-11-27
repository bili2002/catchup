import { describe, expect, it } from 'vitest';
import { isAppleDevice, platformOf } from '#lib/platform.ts';

const IPHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1';
const IPAD_AS_IPAD =
	'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const MAC_OR_IPAD =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
const ANDROID =
	'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const WINDOWS =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const LINUX_FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';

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
		expect(platformOf(MAC_OR_IPAD)).toBe('desktop');
		expect(platformOf(MAC_OR_IPAD, 0)).toBe('desktop');
		expect(platformOf(MAC_OR_IPAD, 5)).toBe('ios');
		// A touch-screen Windows laptop stays what it is.
		expect(platformOf(WINDOWS, 10)).toBe('desktop');
	});
});

describe('isAppleDevice', () => {
	it('is true wherever a Home Screen app might not share the browser’s cookies', () => {
		for (const ua of [IPHONE, IPHONE_CHROME, IPAD_AS_IPAD, MAC_OR_IPAD]) {
			expect(isAppleDevice(ua)).toBe(true);
		}
		for (const ua of [ANDROID, WINDOWS, LINUX_FIREFOX, '', null, undefined]) {
			expect(isAppleDevice(ua)).toBe(false);
		}
	});
});
