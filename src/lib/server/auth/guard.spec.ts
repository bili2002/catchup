import { describe, expect, it } from 'vitest';
import { isPublicRoute } from '#lib/server/auth/guard.ts';

describe('isPublicRoute', () => {
	it.each([
		'/welcome',
		'/health',
		'/manifest.webmanifest',
		'/join',
		'/join/[token]',
		'/join/challenge',
		'/@[username]',
		'/device/[token]',
		'/slots/[id]',
		'/reset/[token]'
	])('lets a signed-out visitor open %s', (routeId) => {
		expect(isPublicRoute(routeId)).toBe(true);
	});

	it.each([
		'/',
		'/new',
		'/friends',
		'/settings',
		'/settings/install',
		'/api/push/subscribe',
		'/joined',
		'/joinx',
		'/welcome-back',
		'/reset',
		'/resets/[token]'
	])('keeps %s for signed-in people', (routeId) => {
		expect(isPublicRoute(routeId)).toBe(false);
	});
});
