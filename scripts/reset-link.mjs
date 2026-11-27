// Prints a one-time, 24-hour password reset link for one person. For the owner, when the app
// cannot be used to make one: above all when it is the owner who is locked out.
//
//   docker exec catchup node scripts/reset-link.mjs <username or id>
//   docker exec catchup node scripts/reset-link.mjs                    lists everyone, with ids
//
// It runs inside the production container, which has no TypeScript source, so it imports only
// `better-sqlite3` and `node:crypto` and repeats three small things from the app, exactly:
// `normaliseUsername` (src/lib/server/accounts/usernames.ts), `newId` / `newToken` / `hashToken`
// (src/lib/server/ids.ts) and the row `createPasswordReset` writes
// (src/lib/server/accounts/resets.ts). `reset-link-script.spec.ts` redeems a link made here
// through the app, so the two cannot drift apart unnoticed.
//
// A shell on the box already owns the database, so this hands out nothing new. It is the ONE
// place an address under /reset/ is printed; it prints no hash and nothing else that signs
// anybody in, and of a failure only SQLite's error code, never its message.

import { createHash, randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';

const RESET_TTL_MS = 24 * 60 * 60 * 1000;

/** @typedef {{ id: string; display_name: string; username: string | null }} Person */

/** @param {string} typed */
function normaliseUsername(typed) {
	return typed.normalize('NFKC').toLowerCase().normalize('NFKC').trim();
}

/** @param {unknown} error */
function codeOf(error) {
	return error instanceof Error && 'code' in error && typeof error.code === 'string'
		? error.code
		: 'an unexpected error';
}

/**
 * A name as it may be printed: a display name can hold anything, and a line break or a terminal
 * escape code in one could draw a row or a link that is not there.
 * @param {string} text
 */
function printable(text) {
	return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
}

/**
 * What to do about a failure of the database, by SQLite's code.
 * @param {string} code
 */
function adviceFor(code) {
	if (code.startsWith('SQLITE_BUSY')) {
		return 'Something else is writing to the database. Wait a moment and run this again.';
	}
	if (code === 'SQLITE_NOTADB' || code.startsWith('SQLITE_CORRUPT')) {
		return 'The file at DATABASE_URL is not a database this server can read.';
	}
	if (code === 'SQLITE_ERROR') {
		return 'If the server has never started on this database, start it once first.';
	}
	return 'See the server log for what is wrong with the database.';
}

/**
 * @param {string} message
 * @returns {1}
 */
function fail(message) {
	console.error(message);
	return 1;
}

/** @returns {number} The process's exit code. */
function main() {
	const typed = process.argv[2];
	if (process.argv.length > 3) {
		return fail('Usage: node scripts/reset-link.mjs <username or id>   (no argument: list people)');
	}
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) return fail('DATABASE_URL is not set: there is no database to look in.');
	const origin = (process.env.ORIGIN ?? '').replace(/\/+$/, '');
	if (typed !== undefined && !origin) {
		return fail('ORIGIN is not set: the link needs the public address. Nothing was changed.');
	}

	let db;
	try {
		db = new Database(databaseUrl, { fileMustExist: true });
		db.pragma('busy_timeout = 5000');
		db.pragma('foreign_keys = ON');
	} catch (error) {
		return fail(`Could not open the database at DATABASE_URL (${codeOf(error)}).`);
	}

	try {
		if (typed === undefined) {
			const people = /** @type {Person[]} */ (
				db.prepare('SELECT id, display_name, username FROM users ORDER BY created_at, id').all()
			);
			console.log('Usage: node scripts/reset-link.mjs <username or id>');
			console.log(people.length === 0 ? 'Nobody has joined yet.' : 'id | username | name');
			for (const person of people) {
				console.log(
					`${person.id} | ${printable(person.username ?? '-')} | ${printable(person.display_name)}`
				);
			}
			return 0;
		}

		// An id is 22 characters and a username at most 20, so the two cannot be confused.
		const person = /** @type {Person | undefined} */ (
			db
				.prepare('SELECT id, display_name, username FROM users WHERE id = ? OR username = ?')
				.get(typed, normaliseUsername(typed))
		);
		if (!person) {
			return fail(
				'No person with that username or id. Run it with no argument to list everyone. Nothing was changed.'
			);
		}

		const token = randomBytes(32).toString('base64url');
		const now = Date.now();
		const expiresAt = now + RESET_TTL_MS;
		db.transaction(() => {
			// As in the app: a new link replaces the ones made for that person earlier and not used.
			db.prepare('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL').run(
				person.id
			);
			db.prepare(
				'INSERT INTO password_resets (id, user_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, NULL, ?, ?)'
			).run(
				randomBytes(16).toString('base64url'),
				person.id,
				createHash('sha256').update(token).digest('hex'),
				now,
				expiresAt
			);
		}).immediate();

		const until = new Date(expiresAt).toISOString().slice(0, 16).replace('T', ' ');
		const who = printable(person.username ?? 'no username yet');
		console.log(
			`Reset link for ${printable(person.display_name)} (${who}). Works once, until ${until} UTC:`
		);
		console.log(`${origin}/reset/${token}`);
		return 0;
	} catch (error) {
		const code = codeOf(error);
		return fail(`The database refused (${code}). ${adviceFor(code)} No link was made.`);
	} finally {
		db.close();
	}
}

process.exitCode = main();
