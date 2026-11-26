import { createHash, randomBytes } from 'node:crypto';

/** A row id: 128 random bits as 22 base64url characters. */
export function newId(): string {
	return randomBytes(16).toString('base64url');
}

/** A secret that travels in a cookie or a link: 256 random bits as 43 base64url characters. */
export function newToken(): string {
	return randomBytes(32).toString('base64url');
}

/** What is stored instead of a session or device-link token: its SHA-256, hex encoded. */
export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}
