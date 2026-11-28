import { describe, expect, it } from 'vitest';
import { createTestDb } from '#lib/server/db/open.ts';
import { ORDINARY } from '#lib/server/users/ordinary-names.ts';
import {
	checkName,
	createUser,
	NAME_MAX_TYPED,
	normalisePhone,
	updateProfile,
	updateTimeZone
} from '#lib/server/users/index.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);

function ana(db = createTestDb()) {
	const created = createUser(db, { displayName: 'Ana', tz: 'Europe/Sofia' }, NOW);
	if (!created.ok) throw new Error(created.error.message);
	return { db, user: created.value };
}

describe('normalisePhone', () => {
	it.each([
		['+15550100', '+15550100'],
		['+1 555 0100', '+15550100'],
		['+1 (555) 01-00', '+15550100'],
		['001 555 0100', '+15550100'],
		['  +44 20.5550.0100 ', '+442055500100'],
		['[+1] 555-0100', '+15550100'],
		['+1 555 010', '+1555010'],
		['+1 555 0100 0000 000', '+155501000000000'],
		// A bracketed trunk zero after the country code is not part of the international number.
		['+44 (0)7700 900123', '+447700900123'],
		['0044 (0)7700 900123', '+447700900123'],
		['+44(0) 7700-900123', '+447700900123'],
		// Separators and invisible marks that arrive with a pasted number.
		['+44\u20117700\u2013900123', '+447700900123'],
		['+44/7700/900123', '+447700900123'],
		['\u200e+44 7700 900123\u202c', '+447700900123'],
		['\u202a+1\u00a0555\u00a00100\u202c', '+15550100']
	])('accepts %j', (input, expected) => {
		expect(normalisePhone(input)).toEqual({ ok: true, value: expected });
	});

	it.each(['5550100', '020 5550 0100', '(555) 0100', '(0)7700 900123'])(
		'asks for a country code on %j',
		(input) => {
			expect(normalisePhone(input)).toEqual({
				ok: false,
				error: { code: 'no_country_code', message: 'Add your country code, e.g. +44' }
			});
		}
	);

	it.each([
		'',
		'call me',
		'+155501',
		'+1234567890123456',
		'+05550100',
		'+1 555 0100 ext 2',
		'++15550100'
	])('refuses %j as not a phone number', (input) => {
		const result = normalisePhone(input);
		expect(result.ok).toBe(false);
		expect(!result.ok && result.error.code).toBe('invalid');
	});
});

describe('checkName', () => {
	const stored = (typed: string) => {
		const checked = checkName(typed);
		if (!checked.ok) throw new Error(checked.error.message);
		return checked.value;
	};
	const refusal = (typed: string) => {
		const checked = checkName(typed);
		return checked.ok ? null : checked.error;
	};

	it('keeps a name in any script, with its accents, vowel signs and emoji, as typed', () => {
		const names = [
			'Ana María',
			'Ana Mari\u0301a',
			'Ни\u0301ко',
			'Μίρα',
			'تيو',
			'מ\u05B4יר\u05B8ה',
			'می\u200Cرا',
			'निको',
			'മീര\u0D4D\u200D',
			'ธ\u0E35โอ',
			'美羅',
			'미라',
			'Bob \u{1F468}\u200D\u{1F469}\u200D\u{1F467}',
			'Teo ❤\uFE0F',
			'Niko \u{1F44D}\u{1F3FD} \u{1F1E7}\u{1F1EC}',
			'Ana \u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}',
			'Bob 1\uFE0F\u20E3'
		];
		for (const name of names) expect(stored(name)).toBe(name);
	});

	it('stores every name of the review corpus byte for byte', () => {
		for (const [label, name] of ORDINARY) {
			expect(checkName(name), label).toEqual({ ok: true, value: name });
		}
	});

	it('refuses a name of only the null notehead, which draws nothing', () => {
		expect(refusal('\u{1D159}')?.code).toBe('name_empty');
	});

	it('cleans silently what cannot be seen or would break the line around the name', () => {
		expect(stored('  Ana \t\n  Mira\u2028Bob\u2029Teo\u00A0\u00A0Niko  ')).toBe(
			'Ana Mira Bob Teo Niko'
		);
		expect(stored('\u202EBob\u2066\u2069\u200E\u200B\u00AD\uFEFF\u2060\u034F')).toBe('Bob');
		expect(stored('Ana\u3164\u3164Bob')).toBe('Ana Bob');
		expect(stored('Mira\u20DD\u0007')).toBe('Mira');
		expect(stored(`Teo${'\u0301'.repeat(30)}`)).toBe(`Teo${'\u0301'.repeat(4)}`);
	});

	it('refuses a name with nothing visible in it as empty', () => {
		const blank = [
			'',
			'   \n\t',
			'\u200D',
			'\u200C\u200D',
			'\u{E0067}\u{E007F}',
			'\uFE0F',
			'\u0301\u0302',
			'\u2800',
			'\u3164',
			'\u202E',
			'\u200B \n'
		];
		for (const name of blank) {
			expect(refusal(name)).toEqual({ code: 'name_empty', message: 'Type a name' });
		}
	});

	it('counts the 40 characters after cleaning, and looks at no more than it must', () => {
		expect(refusal('a'.repeat(41))?.code).toBe('name_too_long');
		expect(stored(`${'a'.repeat(40)}${'\u200B'.repeat(100)}  `)).toBe('a'.repeat(40));
		expect(stored(` ${'🙂'.repeat(40)} `)).toBe('🙂'.repeat(40));
		// Over the cap it is refused before any cleaning, even if what is left would be short.
		expect(refusal(`Ana${' '.repeat(NAME_MAX_TYPED)}`)).toEqual({
			code: 'name_too_long',
			message: 'Keep your name to 40 characters or fewer'
		});
	});

	it('gives a name that, checked again, stays as it is', () => {
		for (const typed of ['\u202EAna\u2028 Bob', `x${'\u0301'.repeat(9)}`, ' 1\u200B\u20E3 ']) {
			const once = stored(typed);
			expect(stored(once)).toBe(once);
		}
	});
});

describe('createUser', () => {
	it('creates a person with random id and invite token', () => {
		const { db, user } = ana();
		expect(user).toMatchObject({
			displayName: 'Ana',
			tz: 'Europe/Sofia',
			phone: null,
			reachNote: null,
			createdAt: NOW
		});
		expect(Buffer.from(user.id, 'base64url')).toHaveLength(16);
		expect(Buffer.from(user.inviteToken, 'base64url')).toHaveLength(32);

		const bob = createUser(db, { displayName: 'Bob' }, NOW);
		expect(bob.ok && bob.value.inviteToken).not.toBe(user.inviteToken);
		expect(bob.ok && bob.value.tz).toBeNull();
	});

	it('trims the name and accepts 1 to 40 characters, counting an emoji as one', () => {
		const db = createTestDb();
		const trimmed = createUser(db, { displayName: '  Mira  ' }, NOW);
		expect(trimmed.ok && trimmed.value.displayName).toBe('Mira');
		const cleaned = createUser(db, { displayName: 'Mira\u2028\u202EBob' }, NOW);
		expect(cleaned.ok && cleaned.value.displayName).toBe('Mira Bob');
		expect(createUser(db, { displayName: 'N' }, NOW).ok).toBe(true);
		expect(createUser(db, { displayName: '🙂'.repeat(40) }, NOW).ok).toBe(true);
	});

	it('refuses an empty or over-long name with a typed error', () => {
		const db = createTestDb();
		const empty = createUser(db, { displayName: '   ' }, NOW);
		expect(!empty.ok && empty.error.code).toBe('name_empty');
		const long = createUser(db, { displayName: 'a'.repeat(41) }, NOW);
		expect(!long.ok && long.error.code).toBe('name_too_long');
	});

	it('drops a time zone that is not an IANA zone', () => {
		const created = createUser(createTestDb(), { displayName: 'Niko', tz: 'Mars/Olympus' }, NOW);
		expect(created.ok && created.value.tz).toBeNull();
	});
});

describe('updateProfile', () => {
	it('changes only the fields it is given', () => {
		const { db, user } = ana();
		const phone = updateProfile(db, user.id, { phone: '001 555 0100' });
		expect(phone.ok && phone.value).toMatchObject({ displayName: 'Ana', phone: '+15550100' });

		const note = updateProfile(db, user.id, { reachNote: '  WhatsApp is best  ' });
		expect(note.ok && note.value).toMatchObject({
			phone: '+15550100',
			reachNote: 'WhatsApp is best'
		});

		const name = updateProfile(db, user.id, { displayName: ' Ana\u202E\nB ' });
		expect(name.ok && name.value).toMatchObject({
			displayName: 'Ana B',
			phone: '+15550100',
			reachNote: 'WhatsApp is best'
		});
	});

	it('clears the phone and the note with an empty string or null', () => {
		const { db, user } = ana();
		updateProfile(db, user.id, { phone: '+15550100', reachNote: 'evenings' });
		const cleared = updateProfile(db, user.id, { phone: '', reachNote: null });
		expect(cleared.ok && cleared.value).toMatchObject({ phone: null, reachNote: null });
	});

	it('returns the phone error and writes nothing when the number is refused', () => {
		const { db, user } = ana();
		const result = updateProfile(db, user.id, { displayName: 'Changed', phone: '5550100' });
		expect(result).toEqual({
			ok: false,
			error: { code: 'no_country_code', message: 'Add your country code, e.g. +44' }
		});
		const unchanged = updateProfile(db, user.id, {});
		expect(unchanged.ok && unchanged.value).toMatchObject({ displayName: 'Ana', phone: null });
	});

	it('refuses a bad name and a note over 80 characters', () => {
		const { db, user } = ana();
		const name = updateProfile(db, user.id, { displayName: '' });
		expect(!name.ok && name.error.code).toBe('name_empty');
		const invisible = updateProfile(db, user.id, { displayName: '\u200D\u200B' });
		expect(!invisible.ok && invisible.error.code).toBe('name_empty');
		expect(updateProfile(db, user.id, { reachNote: 'a'.repeat(80) }).ok).toBe(true);
		const note = updateProfile(db, user.id, { reachNote: 'a'.repeat(81) });
		expect(!note.ok && note.error.code).toBe('reach_note_too_long');
	});

	it('says so when the person does not exist', () => {
		const result = updateProfile(createTestDb(), 'nobody', { displayName: 'Teo' });
		expect(!result.ok && result.error.code).toBe('user_not_found');
	});
});

describe('updateTimeZone', () => {
	it('stores the zone', () => {
		const { db, user } = ana();
		updateTimeZone(db, user.id, 'America/New_York');
		const after = updateProfile(db, user.id, {});
		expect(after.ok && after.value.tz).toBe('America/New_York');
	});
});
