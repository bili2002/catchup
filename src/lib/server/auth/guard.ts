/**
 * Routes a signed-out visitor may open. Everything else redirects to `/welcome`. `/join` (the
 * sign-up page) checks `locals.user` itself, like the folders below.
 */
const PUBLIC_ROUTES = ['/welcome', '/join', '/health', '/manifest.webmanifest'];
/** Route folders that decide for themselves what a signed-out visitor sees. */
const PUBLIC_PREFIXES = ['/join/', '/device/', '/slots/', '/reset/'];

/** `routeId` is `event.route.id`, e.g. `/join/[token]`. */
export function isPublicRoute(routeId: string): boolean {
	return (
		PUBLIC_ROUTES.includes(routeId) || PUBLIC_PREFIXES.some((prefix) => routeId.startsWith(prefix))
	);
}
