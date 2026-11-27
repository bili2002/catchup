// The server's Web Push identity (VAPID): a key pair and a contact address that every message to
// a push service is signed with. All three values are optional in the environment; without them
// notifications are simply off.

import { createECDH } from 'node:crypto';
import { getVapidHeaders } from 'web-push';
import { err, ok, type Result } from '#lib/server/result.ts';

export type Vapid = {
	/** A `mailto:` or `https:` address the push service may contact about our traffic. */
	subject: string;
	/** Given to browsers when they subscribe. Not a secret. */
	publicKey: string;
	privateKey: string;
};

export type VapidErrorCode = 'unset' | 'incomplete' | 'invalid';

const NAMES = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'] as const;

type VapidEnv = {
	VAPID_PUBLIC_KEY?: string;
	VAPID_PRIVATE_KEY?: string;
	VAPID_SUBJECT?: string;
};

/** `mailto:` and `https:` are the two kinds of contact address a push service accepts. */
function isContactAddress(subject: string): boolean {
	try {
		return ['mailto:', 'https:'].includes(new URL(subject).protocol);
	} catch {
		return false;
	}
}

/**
 * The VAPID details from the environment, checked once so that a bad value is reported when the
 * server starts sending and not as a refusal from every push service:
 * - `unset`: none of the three is set (notifications were never set up here);
 * - `incomplete`: some are missing, named in the message;
 * - `invalid`: the subject is not a `mailto:` or `https:` address, web-push refuses a key (its
 *   reason is the message), or the public key is not the private key's.
 *
 * A message never contains a value of any of the three variables, only their names. The message
 * goes to the log, and the likeliest mistake of all is pasting the values against the wrong
 * names: the private key must not be printed because it was put where the subject belongs.
 */
export function readVapid(env: VapidEnv): Result<Vapid, VapidErrorCode> {
	const missing = NAMES.filter((name) => !env[name]);
	if (missing.length === 3) return err('unset', 'The VAPID keys are not set');
	if (missing.length > 0) return err('incomplete', `${missing.join(' and ')} is not set`);

	const vapid: Vapid = {
		subject: env.VAPID_SUBJECT!,
		publicKey: env.VAPID_PUBLIC_KEY!,
		privateKey: env.VAPID_PRIVATE_KEY!
	};
	if (!isContactAddress(vapid.subject)) {
		return err('invalid', 'VAPID_SUBJECT must be a mailto: or https: address');
	}
	try {
		// web-push exports no validators of its own: signing for a made-up push service runs them all.
		getVapidHeaders(
			'https://push.invalid',
			vapid.subject,
			vapid.publicKey,
			vapid.privateKey,
			'aes128gcm'
		);
		const pair = createECDH('prime256v1');
		pair.setPrivateKey(Buffer.from(vapid.privateKey, 'base64url'));
		if (pair.getPublicKey().toString('base64url') !== vapid.publicKey) {
			return err('invalid', 'VAPID_PUBLIC_KEY is not the public key of VAPID_PRIVATE_KEY');
		}
	} catch (error) {
		// web-push's own words, which may quote what it was given: every value is blanked out.
		let message = error instanceof Error ? error.message : String(error);
		for (const name of NAMES) message = message.replaceAll(env[name]!, `[${name}]`);
		return err('invalid', message);
	}
	return ok(vapid);
}
