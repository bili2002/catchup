import { describe, expect, it } from 'vitest';
import { hashToken, newId, newToken } from '#lib/server/ids.ts';

describe('ids', () => {
	it('makes ids of 128 random bits and tokens of 256', () => {
		expect(Buffer.from(newId(), 'base64url')).toHaveLength(16);
		expect(Buffer.from(newToken(), 'base64url')).toHaveLength(32);
		expect(newId()).toMatch(/^[A-Za-z0-9_-]{22}$/);
	});

	it('does not repeat', () => {
		const ids = new Set(Array.from({ length: 1000 }, () => newId()));
		expect(ids.size).toBe(1000);
	});

	it('hashes a token to the same SHA-256 hex every time', () => {
		expect(hashToken('abc')).toBe(
			'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
		);
		expect(hashToken('abc')).not.toBe(hashToken('abd'));
	});
});
