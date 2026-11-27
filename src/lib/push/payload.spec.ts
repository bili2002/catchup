import { describe, expect, it } from 'vitest';
import {
	FALLBACK_PAYLOAD,
	isPushAck,
	pushRefused,
	pushShown,
	readPayload,
	sitePath,
	siteUrl
} from '#lib/push/payload.ts';

describe('readPayload', () => {
	it('reads what the server wrote', () => {
		const payload = {
			title: 'Ana is free 18:00–19:00',
			body: 'Tap to claim it.',
			tag: 'slot-abc',
			url: '/slots/abc'
		};
		expect(readPayload(JSON.parse(JSON.stringify(payload)))).toEqual(payload);
	});

	it('always gives something to show: the fallback for anything without a title', () => {
		for (const input of [null, undefined, 'text', 7, [], {}, { title: '' }, { title: 7 }]) {
			expect(readPayload(input)).toEqual(FALLBACK_PAYLOAD);
		}
		expect(FALLBACK_PAYLOAD.title).not.toBe('');
		expect(FALLBACK_PAYLOAD.tag).not.toBe('');
	});

	it('fills in what is missing, and never keeps an address that leaves the site', () => {
		expect(readPayload({ title: 'Hello' })).toEqual({
			title: 'Hello',
			body: '',
			tag: 'catchup',
			url: '/'
		});
		expect(readPayload({ title: 'Hello', tag: '', url: 'https://evil.example/' })).toMatchObject({
			tag: 'catchup',
			url: '/'
		});
	});
});

describe('sitePath', () => {
	it('keeps a path on this site', () => {
		expect(sitePath('/slots/abc')).toBe('/slots/abc');
		expect(sitePath('/settings/notifications?x=1#y')).toBe('/settings/notifications?x=1#y');
		expect(sitePath('/')).toBe('/');
	});

	it('turns everything else into the home page', () => {
		for (const url of [
			'https://evil.example/slots/abc',
			'//evil.example',
			'/\\evil.example',
			'\\\\evil.example',
			'javascript:alert(1)',
			'slots/abc',
			'',
			null,
			undefined,
			7
		]) {
			expect(sitePath(url)).toBe('/');
		}
	});

	it('refuses white space and control characters, which a browser would drop to make `//host`', () => {
		for (const url of [
			'/\t/evil.example',
			'/\n/evil.example',
			'/\r\n/evil.example',
			'/ /evil.example',
			'/slots/abc\u0000',
			'/slots/caf\u00e9',
			'/\u2028/evil.example'
		]) {
			expect(sitePath(url), JSON.stringify(url)).toBe('/');
			expect(siteUrl(url, 'https://catchup.example').href).toBe('https://catchup.example/');
		}
	});
});

describe('siteUrl', () => {
	const ORIGIN = 'https://catchup.example:8443';

	it('is the path on this site', () => {
		expect(siteUrl('/slots/abc', ORIGIN).href).toBe(`${ORIGIN}/slots/abc`);
		expect(siteUrl('/settings/notifications?x=1', ORIGIN).href).toBe(
			`${ORIGIN}/settings/notifications?x=1`
		);
	});

	it('never leaves the site, whatever it is given', () => {
		for (const url of [
			'https://evil.example/',
			'//evil.example/slots/abc',
			'/\\evil.example',
			'/\t/evil.example',
			'/\n/evil.example',
			'/\r\n/evil.example',
			'javascript:alert(1)',
			null,
			{ url: '/slots/abc' }
		]) {
			const target = siteUrl(url, ORIGIN);
			expect(target.origin, JSON.stringify(url)).toBe(ORIGIN);
			expect(target.pathname).toBe('/');
		}
	});
});

describe('what the service worker tells an open page', () => {
	it('says the notification was shown, or why not', () => {
		expect(pushShown('test')).toEqual({
			type: 'catchup-push',
			tag: 'test',
			shown: true,
			reason: ''
		});
		expect(
			pushRefused('test', new TypeError('No notification permission has been granted'))
		).toEqual({
			type: 'catchup-push',
			tag: 'test',
			shown: false,
			reason: 'No notification permission has been granted'
		});
		expect(pushRefused('test', 'blocked').reason).toBe('blocked');
		expect(pushRefused('test', undefined).reason).toBe('the browser gave no reason');
		expect(pushRefused('test', { odd: true }).reason).toBe('the browser gave no reason');
	});

	it('is told apart from any other message a page may get', () => {
		expect(isPushAck(pushShown('test'))).toBe(true);
		expect(isPushAck(pushRefused('slot-abc', 'no'))).toBe(true);
		for (const other of [
			null,
			'catchup-push',
			{},
			{ type: 'catchup-push' },
			{ type: 'other', tag: 't', shown: true, reason: '' }
		]) {
			expect(isPushAck(other)).toBe(false);
		}
	});
});
