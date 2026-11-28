/**
 * The path of a person's short link, `/@<username>`, for a stored (normalised) username. Encoded,
 * so that a username in another alphabet still makes a path `safeNext` lets through.
 */
export function shortLinkPath(username: string): string {
	return `/@${encodeURIComponent(username)}`;
}
