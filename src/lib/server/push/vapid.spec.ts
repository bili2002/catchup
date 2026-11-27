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
			// The reason is logged and shown to nobody else, but a key must not be in it all the same.
			expect(!read.ok && read.error.message).not.toContain(keys.privateKey);
			expect(!read.ok && read.error.message).not.toContain('not a key');
		}
		expect(readVapid({ ...env, VAPID_PUBLIC_KEY: other.publicKey })).toMatchObject({
			error: { message: 'VAPID_PUBLIC_KEY is not the public key of VAPID_PRIVATE_KEY' }
		});
		vi.restoreAllMocks();
	});
});
