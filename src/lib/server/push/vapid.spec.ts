import { generateVAPIDKeys } from 'web-push';
import { describe, expect, it, vi } from 'vitest';
import { readVapid } from '#lib/server/push/vapid.ts';

const keys = generateVAPIDKeys();
const env = {
	VAPID_PUBLIC_KEY: keys.publicKey,
	VAPID_PRIVATE_KEY: keys.privateKey,
	VAPID_SUBJECT: 'https://catchup.example'
};

describe('readVapid', () => {
	it('never prints a key that was pasted against the wrong name', () => {
		const swaps = [
			// The private key where the subject belongs: web-push would quote it back.
			{ ...env, VAPID_SUBJECT: keys.privateKey, VAPID_PRIVATE_KEY: env.VAPID_SUBJECT },
			{ ...env, VAPID_SUBJECT: keys.publicKey, VAPID_PUBLIC_KEY: env.VAPID_SUBJECT },
			{ ...env, VAPID_PUBLIC_KEY: keys.privateKey, VAPID_PRIVATE_KEY: keys.publicKey },
			// A subject that passes for an address and still holds the key.
			{ ...env, VAPID_SUBJECT: `https://${keys.privateKey}`, VAPID_PRIVATE_KEY: 'oops' }
		];
		for (const swapped of swaps) {
			const read = readVapid(swapped);
			expect(read).toMatchObject({ ok: false, error: { code: 'invalid' } });
			const message = read.ok ? '' : read.error.message;
			expect(message).not.toContain(keys.privateKey);
			expect(message).not.toContain(keys.publicKey);
			expect(message).not.toContain('oops');
			expect(message).toMatch(/VAPID_|Vapid/);
		}
		expect(readVapid(swaps[0])).toMatchObject({
			error: { message: 'VAPID_SUBJECT must be a mailto: or https: address' }
		});
	});

	it('gives the three values when they are all set and belong together', () => {
		expect(readVapid(env)).toEqual({
			ok: true,
			value: {
				subject: 'https://catchup.example',
				publicKey: keys.publicKey,
				privateKey: keys.privateKey
			}
		});
		expect(readVapid({ ...env, VAPID_SUBJECT: 'mailto:ana@catchup.example' }).ok).toBe(true);
	});

	it('is "unset" when none is set: push was never set up here', () => {
		expect(readVapid({})).toMatchObject({ ok: false, error: { code: 'unset' } });
		expect(
			readVapid({ VAPID_PUBLIC_KEY: undefined, VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: undefined })
		).toMatchObject({ ok: false, error: { code: 'unset' } });
	});

	it('names what is missing when only some are set', () => {
		expect(readVapid({ ...env, VAPID_SUBJECT: undefined })).toEqual({
			ok: false,
			error: { code: 'incomplete', message: 'VAPID_SUBJECT is not set' }
		});
		expect(readVapid({ VAPID_SUBJECT: env.VAPID_SUBJECT })).toEqual({
			ok: false,
			error: { code: 'incomplete', message: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY is not set' }
		});
	});

	it('refuses a subject that is not an address, a key of the wrong size, and a pair that does not match', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const other = generateVAPIDKeys();
		const bad = [
			{ ...env, VAPID_SUBJECT: 'catchup.example' },
			{ ...env, VAPID_SUBJECT: 'http://catchup.example' },
			{ ...env, VAPID_PUBLIC_KEY: keys.publicKey.slice(2) },
			{ ...env, VAPID_PRIVATE_KEY: `${keys.privateKey}==` },
			{ ...env, VAPID_PRIVATE_KEY: 'not a key' },
			{ ...env, VAPID_PUBLIC_KEY: other.publicKey }
		];
		for (const one of bad) {
			const read = readVapid(one);
			expect(read).toMatchObject({ ok: false, error: { code: 'invalid' } });
			// The reason goes to the log: none of the three values may be in it, right or wrong.
			for (const value of Object.values(one)) {
				expect(!read.ok && read.error.message).not.toContain(value);
			}
		}
		expect(readVapid({ ...env, VAPID_SUBJECT: 'catchup.example' })).toMatchObject({
			error: { message: 'VAPID_SUBJECT must be a mailto: or https: address' }
		});
		expect(readVapid({ ...env, VAPID_PUBLIC_KEY: other.publicKey })).toMatchObject({
			error: { message: 'VAPID_PUBLIC_KEY is not the public key of VAPID_PRIVATE_KEY' }
		});
		vi.restoreAllMocks();
	});
});
