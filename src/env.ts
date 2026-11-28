import { defineEnvVars } from '@sveltejs/kit/env';

// Every variable the app reads through `$app/env/private`. Optional ones use
// `schema: (v) => v || undefined`, so leaving them unset (or empty) does not fail the build.
const optional = (value: string | undefined) => value || undefined;

export const variables = defineEnvVars({
	DATABASE_URL: { description: 'Path of the SQLite database file.' },
	SETUP_TOKEN: {
		schema: optional,
		description: 'Opening /join/<SETUP_TOKEN> creates the first account, while no user exists.'
	},
	ALTCHA_HMAC_KEY: {
		schema: optional,
		description:
			'Signs the bot check on the sign-up page (/join), at least 32 characters. Unset: sign-up is closed.'
	},
	VAPID_PUBLIC_KEY: { schema: optional, description: 'Web Push (VAPID) public key.' },
	VAPID_PRIVATE_KEY: { schema: optional, description: 'Web Push (VAPID) private key.' },
	VAPID_SUBJECT: {
		schema: optional,
		description: 'Web Push contact, a mailto: or https: URL sent to push services.'
	}
});
