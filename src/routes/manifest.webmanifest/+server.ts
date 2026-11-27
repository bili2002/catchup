import { isLiveManifestCode } from '#lib/server/auth/manifest-code.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

/** `--color-bg` in light mode: the page behind the splash screen and the status bar. */
const BACKGROUND = '#f6f5f1';

/**
 * The web app manifest: what "Add to Home Screen" reads. Public to the route guard, because
 * browsers fetch a manifest without cookies; nothing here looks at who is asking.
 *
 * `?c=<code>` is how a signed-in page hands its person over to the installed app (see
 * `manifest-code.ts`): while the code is unused and unexpired the app starts at `/device/<code>`,
 * the "Sign in as «Name»" screen. With no code, or one that no longer works, it starts at `/`.
 * Looking redeems nothing, and the answer tells whoever sent a code only what they already held.
 */
export const GET: RequestHandler = ({ url }) => {
	const code = url.searchParams.get('c');
	const startUrl =
		code !== null && isLiveManifestCode(getDb(), code, Date.now()) ? `/device/${code}` : '/';

	const manifest = {
		name: 'Catchup',
		short_name: 'Catchup',
		// Fixed, so that the app stays the same app whatever its start address is this time.
		id: '/',
		start_url: startUrl,
		// Said outright: by default the scope is the start address's folder, which would be
		// `/device/` and leave the feed outside the app.
		scope: '/',
		display: 'standalone',
		theme_color: BACKGROUND,
		background_color: BACKGROUND,
		icons: [
			{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
			{ src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
			{
				src: '/icons/icon-maskable-512.png',
				sizes: '512x512',
				type: 'image/png',
				purpose: 'maskable'
			}
		]
	};

	return new Response(JSON.stringify(manifest), {
		headers: {
			'content-type': 'application/manifest+json',
			// The address may carry a sign-in code and the answer repeats it: nobody keeps a copy.
			'cache-control': 'private, no-store'
		}
	});
};
