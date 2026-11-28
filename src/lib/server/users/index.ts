import { eq } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import { users, type User } from '#lib/server/db/schema.ts';
import { newId, newToken } from '#lib/server/ids.ts';
import { err, ok, type Result } from '#lib/server/result.ts';
import { hasVisible, lockScreenText } from '#lib/text.ts';
import { isValidTimeZone } from '#lib/time.ts';
import { normalisePhone, type PhoneErrorCode } from '#lib/server/users/phone.ts';

export { normalisePhone, type PhoneErrorCode } from '#lib/server/users/phone.ts';

export const NAME_MAX_LENGTH = 40;
/**
 * The most UTF-16 units of typed text that are looked at as a name at all: forty characters with
 * marks, emoji and some stray spaces fit easily, and cleaning half a megabyte would hold up every
 * other request.
 */
export const NAME_MAX_TYPED = 256;
export const REACH_NOTE_MAX_LENGTH = 80;

export type NameErrorCode = 'name_empty' | 'name_too_long';
export type ProfileErrorCode =
	NameErrorCode | PhoneErrorCode | 'reach_note_too_long' | 'user_not_found';

/**
 * Counts code points, not UTF-16 units: 😀 is one, not two. An emoji made of several code points
 * (a family, a flag, a keycap) counts as several.
 */
function length(text: string): number {
	return [...text].length;
}

function nameTooLong() {
	return err('name_too_long', `Keep your name to ${NAME_MAX_LENGTH} characters or fewer`);
}

/**
 * The name as it would be stored, or why it cannot be one. A name is shown next to other words
 * (on the feed, on the slot's page, in a friend's notification), so it is stored on one line and
 * cannot reorder or break the words around it: cleaned by `lockScreenText`, silently, since what
 * it drops is invisible or exotic (line breaks and runs of spaces become one space; control,
 * direction and invisible characters, enclosing marks other than the keycap emoji, and a fifth
 * non-spacing mark on one letter go). Then it must have something visible in it ("Type a name")
 * and at most 40 characters, counted in code points (`length`).
 */
export function checkName(input: string): Result<string, NameErrorCode> {
	// Before any cleaning: see `NAME_MAX_TYPED`.
	if (input.length > NAME_MAX_TYPED) return nameTooLong();
	const name = lockScreenText(input);
	if (!hasVisible(name)) return err('name_empty', 'Type a name');
	if (length(name) > NAME_MAX_LENGTH) return nameTooLong();
	return ok(name);
}

/**
 * Creates a person with a fresh id and personal invite token. The name is stored as `checkName`
 * gives it. A `tz` that is not an IANA zone is dropped rather than refused.
 */
export function createUser(
	db: Db,
	input: { displayName: string; tz?: string | null },
	now: number
): Result<User, NameErrorCode> {
	const name = checkName(input.displayName);
	if (!name.ok) return name;
	const user = db
		.insert(users)
		.values({
			id: newId(),
			displayName: name.value,
			tz: input.tz && isValidTimeZone(input.tz) ? input.tz : null,
			inviteToken: newToken(),
			createdAt: now
		})
		.returning()
		.get();
	return ok(user);
}

/**
 * Changes only the fields that are present. `phone` and `reachNote` are cleared by `null` or an
 * empty string; a phone number is stored normalised. Nothing is written when any field is refused.
 */
export function updateProfile(
	db: Db,
	userId: string,
	input: { displayName?: string; phone?: string | null; reachNote?: string | null }
): Result<User, ProfileErrorCode> {
	const changes: Partial<Pick<User, 'displayName' | 'phone' | 'reachNote'>> = {};

	if (input.displayName !== undefined) {
		const name = checkName(input.displayName);
		if (!name.ok) return name;
		changes.displayName = name.value;
	}
	if (input.phone !== undefined) {
		const typed = input.phone?.trim() ?? '';
		if (typed === '') {
			changes.phone = null;
		} else {
			const phone = normalisePhone(typed);
			if (!phone.ok) return phone;
			changes.phone = phone.value;
		}
	}
	if (input.reachNote !== undefined) {
		const note = input.reachNote?.trim() ?? '';
		if (length(note) > REACH_NOTE_MAX_LENGTH) {
			return err(
				'reach_note_too_long',
				`Keep the note to ${REACH_NOTE_MAX_LENGTH} characters or fewer`
			);
		}
		changes.reachNote = note === '' ? null : note;
	}

	const user =
		Object.keys(changes).length === 0
			? db.select().from(users).where(eq(users.id, userId)).get()
			: db.update(users).set(changes).where(eq(users.id, userId)).returning().get();
	if (!user) return err('user_not_found', 'This account no longer exists');
	return ok(user);
}

/** Stores the zone a browser reported. The caller checks it with `isValidTimeZone` first. */
export function updateTimeZone(db: Db, userId: string, tz: string): void {
	db.update(users).set({ tz }).where(eq(users.id, userId)).run();
}
