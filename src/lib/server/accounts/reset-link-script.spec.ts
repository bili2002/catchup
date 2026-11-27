// `scripts/reset-link.mjs` cannot import the app's code (it runs where only the build exists), so
// it repeats how a reset token and its row are made. These tests run the script itself on a
// scratch database file and then use its link through the app: if the two ever disagree, a link
// the owner prints when locked out would not work.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	createPasswordReset,
	PASSWORD_RESET_TTL_MS,
	passwordResetUsedBy,
	peekPasswordReset,
	redeemPasswordReset
} from '#lib/server/accounts/resets.ts';
import { verifySignIn } from '#lib/server/accounts/verify-sign-in.ts';
import { createSession, getUserBySessionToken } from '#lib/server/auth/sessions.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrateDb, type Db } from '#lib/server/db/open.ts';
import * as schema from '#lib/server/db/schema.ts';
import { passwordResets } from '#lib/server/db/schema.ts';
import { hashToken } from '#lib/server/ids.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

// The rules, not the cost: the cheapest hash the format allows. `hash.spec.ts` runs the real one.
vi.mock('#lib/server/accounts/scrypt-params.ts', () => ({ SCRYPT: { N: 2 ** 14, r: 8, p: 1 } }));
vi.setConfig({ testTimeout: 30_000 });

const SCRIPT = path.join(process.cwd(), 'scripts', 'reset-link.mjs');
const ORIGIN = 'https://catchup.example';
const NOW = Date.UTC(2026, 10, 27, 12, 0);

let folder: string;
let file: string;
let client: Database.Database;
let db: Db;

beforeEach(() => {
	resetRateLimits();
	folder = mkdtempSync(path.join(tmpdir(), 'catchup-reset-link-'));
	file = path.join(folder, 'scratch.db');
	// Opened as the server opens it (`openDb`), but keeping the handle so the file can be closed.
	client = new Database(file);
	client.pragma('journal_mode = WAL');
	client.pragma('foreign_keys = ON');
	client.pragma('busy_timeout = 5000');
	db = drizzle(client, { schema });
	migrateDb(db);
});

afterEach(() => {
	client.close();
	rmSync(folder, { recursive: true });
});

/** Runs the script as the README says to, with only the two variables it reads. */
function run(args: string[], env: Record<string, string> = { DATABASE_URL: file, ORIGIN }) {
	const done = spawnSync(process.execPath, [SCRIPT, ...args], {
		env: { PATH: process.env.PATH ?? '', ...env },
		encoding: 'utf8'
	});
	return { status: done.status, stdout: done.stdout, stderr: done.stderr };
}

/** The token in the one `/reset/` address the script printed. */
function tokenIn(stdout: string): string {
	const found = [...stdout.matchAll(/https:\/\/catchup\.example\/reset\/([A-Za-z0-9_-]+)/g)];
	expect(found).toHaveLength(1);
	return found[0][1];
}

describe('scripts/reset-link.mjs', () => {
	it('prints a link whose token and row are exactly what the app makes, and nothing else that opens anything', () => {
		const ana = insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
		const before = Date.now();

		const ran = run(['ana.m']);

		expect(ran).toMatchObject({ status: 0, stderr: '' });
		const token = tokenIn(ran.stdout);
		expect(Buffer.from(token, 'base64url')).toHaveLength(32);
		expect(ran.stdout).toMatch(
			/^Reset link for Ana \(ana\.m\)\. Works once, until \d{4}-\d\d-\d\d \d\d:\d\d UTC:\nhttps:\/\/catchup\.example\/reset\/[A-Za-z0-9_-]{43}\n$/
		);
		const rows = db.select().from(passwordResets).all();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			userId: ana.id,
			tokenHash: hashToken(token),
			createdBy: null,
			usedAt: null
		});
		expect(Buffer.from(rows[0].id, 'base64url')).toHaveLength(16);
		expect(rows[0].createdAt).toBeGreaterThanOrEqual(before);
		expect(rows[0].expiresAt - rows[0].createdAt).toBe(PASSWORD_RESET_TTL_MS);
		// The hash is what the database keeps; it is not for anybody's terminal.
		expect(ran.stdout).not.toContain(rows[0].tokenHash);
	});

	it('makes a link the app redeems: once, setting the password and signing the person out', async () => {
		const ana = insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
		const session = createSession(db, ana.id, NOW);
		const token = tokenIn(run(['ana.m']).stdout);
		const now = Date.now();

		expect(peekPasswordReset(db, token, now)).toEqual({
			userId: ana.id,
			displayName: 'Ana',
			username: 'ana.m',
			needsUsername: false
		});
		const redeemed = await redeemPasswordReset(db, token, { password: 'pumpkin soup 43' }, now);

		expect(redeemed).toMatchObject({ ok: true, value: { id: ana.id } });
		expect(getUserBySessionToken(db, session)).toBeNull();
		expect(passwordResetUsedBy(db, token)).toBe(ana.id);
		const signedIn = await verifySignIn(
			db,
			{ username: 'ana.m', password: 'pumpkin soup 43' },
			'192.0.2.1',
			now
		);
		expect(signedIn).toMatchObject({ ok: true, value: { id: ana.id } });
		const again = await redeemPasswordReset(db, token, { password: 'another soup 44' }, now);
		expect(again).toMatchObject({ ok: false, error: { code: 'reset_invalid' } });
	});

	it('finds a person by username however it is typed, or by id', () => {
		const ana = insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);

		for (const typed of ['ANA.M', ' Ana.m ', 'ａｎａ.ｍ', ana.id]) {
			const ran = run([typed]);
			expect(ran.status, typed).toBe(0);
			expect(peekPasswordReset(db, tokenIn(ran.stdout), Date.now())?.userId).toBe(ana.id);
		}
	});

	it('works for the owner and for a person who has no username yet, who then chooses one', async () => {
		const owner = insertUser(db, { displayName: 'Mira', isAdmin: true }, NOW);

		const ran = run([owner.id]);

		expect(ran.stdout).toContain('Reset link for Mira (no username yet).');
		const token = tokenIn(ran.stdout);
		expect(peekPasswordReset(db, token, Date.now())?.needsUsername).toBe(true);
		const redeemed = await redeemPasswordReset(
			db,
			token,
			{ username: 'mira', password: 'pumpkin soup 43' },
			Date.now()
		);
		expect(redeemed).toMatchObject({ ok: true, value: { username: 'mira', isAdmin: true } });
	});

	it('replaces the unused links made for that person before, the app’s included', () => {
		const owner = insertUser(db, { displayName: 'Mira', username: 'mira', isAdmin: true }, NOW);
		const ana = insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
		const fromApp = createPasswordReset(db, owner.id, ana.id, Date.now());
		const forOwner = createPasswordReset(db, owner.id, owner.id, Date.now());
		if (!fromApp.ok || !forOwner.ok) throw new Error('could not make the links');
		const first = tokenIn(run(['ana.m']).stdout);

		const second = tokenIn(run(['ana.m']).stdout);

		const now = Date.now();
		expect(peekPasswordReset(db, fromApp.value.token, now)).toBeNull();
		expect(peekPasswordReset(db, first, now)).toBeNull();
		expect(peekPasswordReset(db, second, now)?.userId).toBe(ana.id);
		// Somebody else's link is left alone.
		expect(peekPasswordReset(db, forOwner.value.token, now)?.userId).toBe(owner.id);
	});

	it('with no argument lists everyone with their id, and makes no link', () => {
		const ana = insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW + 1);

		const ran = run([], { DATABASE_URL: file });

		expect(ran).toMatchObject({ status: 0, stderr: '' });
		expect(ran.stdout.split('\n')).toEqual([
			'Usage: node scripts/reset-link.mjs <username or id>',
			'id | username | name',
			`${ana.id} | ana.m | Ana`,
			`${bob.id} | - | Bob`,
			''
		]);
		expect(ran.stdout).not.toContain('/reset/');
		expect(ran.stdout).not.toContain(ana.inviteToken);
		expect(db.select().from(passwordResets).all()).toEqual([]);
	});

	it('fails, in plain words and changing nothing, for nobody, a missing setting or a missing database', () => {
		insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
		const missing = path.join(folder, 'missing.db');

		const failures = [
			run(['nobody.here']),
			run(['ana.m'], { DATABASE_URL: file }),
			run(['ana.m'], { ORIGIN }),
			run(['ana.m'], { DATABASE_URL: missing, ORIGIN }),
			run(['ana.m', 'extra'])
		];

		expect(failures.map(({ status }) => status)).toEqual([1, 1, 1, 1, 1]);
		expect(failures.map(({ stdout }) => stdout)).toEqual(['', '', '', '', '']);
		expect(failures.map(({ stderr }) => stderr.split(/[.:]/)[0])).toEqual([
			'No person with that username or id',
			'ORIGIN is not set',
			'DATABASE_URL is not set',
			'Could not open the database at DATABASE_URL (SQLITE_CANTOPEN)',
			'Usage'
		]);
		expect(db.select().from(passwordResets).all()).toEqual([]);
	});

	it('takes the public address with or without a trailing slash', () => {
		insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);

		const ran = run(['ana.m'], { DATABASE_URL: file, ORIGIN: `${ORIGIN}/` });

		expect(ran.status).toBe(0);
		expect(ran.stdout).not.toContain('example//reset');
		tokenIn(ran.stdout);
	});
});
