import type { Cookies } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '#lib/server/auth/cookie.ts';
import { createSession, getUserBySessionToken } from '#lib/server/auth/sessions.ts';
import { signInAs } from '#lib/server/auth/sign-in.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { sessions, type User } from '#lib/server/db/schema.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);

/** A browser's cookies, as far as signing in uses them: what was set is kept in `jar`. */
function browser() {
	const jar = new Map<string, string>();
	const cookies = {
		get: (name: string) => jar.get(name),
		set: (name: string, value: string) => void jar.set(name, value),
		delete: (name: string) => void jar.delete(name)
	} as unknown as Cookies;
	return { jar, cookies };
}

/** Somebody signed in on that browser, as the hook would describe them in `locals`. */
function signedIn(db: Db, user: User, jar: Map<string, string>) {
	const token = createSession(db, user.id, NOW);
	jar.set(SESSION_COOKIE, token);
	return { user, sessionId: getUserBySessionToken(db, token)!.session.id, token };
}

describe('signInAs', () => {
	it('starts a session for the person on a signed-out browser', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const { jar, cookies } = browser();

		signInAs(db, cookies, { user: null, sessionId: null }, ana, NOW);

		const found = getUserBySessionToken(db, jar.get(SESSION_COOKIE)!);
		expect(found?.user.id).toBe(ana.id);
		expect(found?.session).toMatchObject({ createdAt: NOW, revokedAt: null });
		expect(db.select().from(sessions).all()).toHaveLength(1);
	});

	it('leaves everything as it is when that person is signed in already', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const { jar, cookies } = browser();
		const current = signedIn(db, ana, jar);

		signInAs(db, cookies, current, ana, NOW + 5);

		// The same cookie, the same single session, not revoked: notifications keep arriving.
		expect(jar.get(SESSION_COOKIE)).toBe(current.token);
		const rows = db.select().from(sessions).all();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ id: current.sessionId, revokedAt: null });
	});

	it('revokes the session of whoever else was signed in, and starts one for the person', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const { jar, cookies } = browser();
		const bobs = signedIn(db, bob, jar);
		// Bob's other device is none of this browser's business.
		const bobsLaptop = createSession(db, bob.id, NOW);

		signInAs(db, cookies, bobs, ana, NOW + 5);

		expect(getUserBySessionToken(db, bobs.token)).toBeNull();
		const old = db
			.select()
			.from(sessions)
			.all()
			.find((row) => row.id === bobs.sessionId);
		expect(old?.revokedAt).toBe(NOW + 5);
		expect(jar.get(SESSION_COOKIE)).not.toBe(bobs.token);
		expect(getUserBySessionToken(db, jar.get(SESSION_COOKIE)!)?.user.id).toBe(ana.id);
		expect(getUserBySessionToken(db, bobsLaptop)?.user.id).toBe(bob.id);
	});
});
