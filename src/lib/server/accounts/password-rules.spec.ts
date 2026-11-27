import { describe, expect, it } from 'vitest';
import { FLOOD, longestNormalised } from '#lib/server/accounts/fixtures.ts';
import {
	checkPassword,
	normalisePassword,
	PASSWORD_MAX,
	PASSWORD_MAX_TYPED,
	PASSWORD_MIN,
	passwordToVerify
} from '#lib/server/accounts/password-rules.ts';

const ana = { username: 'ana.maria', displayName: 'Ana Maria' };
const code = (typed: string, person = ana) => {
	const checked = checkPassword(typed, person);
	return checked.ok ? 'accepted' : checked.error.code;
};

describe('normalisePassword', () => {
	it('folds compatibility forms and nothing else', () => {
		// Full-width letters and a decomposed accent, as another keyboard might send them.
		expect(normalisePassword('ｐａｓｓ')).toBe('pass');
		expect(normalisePassword('cafe\u0301')).toBe('café');
		// Case and spaces are part of the password.
		expect(normalisePassword('  Pass Word  ')).toBe('  Pass Word  ');
	});
});

describe('checkPassword', () => {
	it('accepts 8 to 200 characters of any kind and returns what will be hashed', () => {
		expect(checkPassword('12345678', ana)).toEqual({ ok: true, value: '12345678' });
		expect(checkPassword('aaaaaaaa', ana)).toEqual({ ok: true, value: 'aaaaaaaa' });
		expect(checkPassword('x'.repeat(PASSWORD_MAX), ana).ok).toBe(true);
		expect(checkPassword('ｐａｓｓｗｏｒｄ', ana)).toEqual({ ok: true, value: 'password' });
	});

	it('never trims: spaces count as characters', () => {
		expect(checkPassword('  ab cd  ', ana)).toEqual({ ok: true, value: '  ab cd  ' });
		expect(code(' '.repeat(PASSWORD_MIN))).toBe('accepted');
	});

	it('refuses fewer than 8 and more than 200 characters, counting an emoji as one', () => {
		expect(code('')).toBe('password_too_short');
		expect(code('1234567')).toBe('password_too_short');
		expect(code('🙂'.repeat(7))).toBe('password_too_short');
		expect(code('🙂'.repeat(8))).toBe('accepted');
		expect(code('🙂'.repeat(PASSWORD_MAX))).toBe('accepted');
		expect(code('x'.repeat(PASSWORD_MAX + 1))).toBe('password_too_long');
	});

	it('refuses the username and the name, whatever the case', () => {
		expect(code('ana.maria')).toBe('password_is_name');
		expect(code('ANA.Maria')).toBe('password_is_name');
		expect(code('ana maria')).toBe('password_is_name');
		expect(code('ANA MARIA')).toBe('password_is_name');
		expect(code('ａｎａ.ｍａｒｉａ')).toBe('password_is_name');
		// The name is compared as it is stored, trimmed.
		expect(code('ana maria', { username: 'ana', displayName: '  Ana Maria ' })).toBe(
			'password_is_name'
		);
		// Containing it is fine.
		expect(code('ana.maria1')).toBe('accepted');
	});

	it('says what is wrong in a few plain words', () => {
		const message = (typed: string) => {
			const checked = checkPassword(typed, ana);
			return checked.ok ? null : checked.error.message;
		};
		expect(message('short')).toBe('8 characters or more');
		expect(message('x'.repeat(201))).toBe('200 characters or fewer');
		expect(message('ana.maria')).toBe("Don't use your name or username as the password");
	});

	it('refuses by its length as typed, without normalising it, text longer than a password can need', async () => {
		let checked: ReturnType<typeof checkPassword> | undefined;

		const longest = await longestNormalised(() => {
			checked = checkPassword(FLOOD, ana);
		});

		expect(checked).toEqual({
			ok: false,
			error: { code: 'password_too_long', message: '200 characters or fewer' }
		});
		expect(longest).toBe(0);
		expect(PASSWORD_MAX_TYPED).toBe(2048);
		expect(code('x'.repeat(PASSWORD_MAX_TYPED + 1))).toBe('password_too_long');
		// At the cap it is looked at like any other text (and is too long as a password too).
		expect(code('x'.repeat(PASSWORD_MAX_TYPED))).toBe('password_too_long');
	});

	it('loses no real password to that cap: two hundred characters typed the long way are accepted', () => {
		// A Hangul syllable typed as its three letters composes to one character.
		const typed = '\u1112\u1161\u11ab'.repeat(PASSWORD_MAX);

		expect(typed).toHaveLength(600);
		expect(checkPassword(typed, ana)).toEqual({ ok: true, value: '\ud55c'.repeat(PASSWORD_MAX) });
	});
});

describe('passwordToVerify', () => {
	it('gives the typed password in the form a stored one is compared in', () => {
		expect(passwordToVerify('ｐａｓｓ cafe\u0301 ')).toBe('pass caf\u00e9 ');
		// Shorter than any password may be set: it is still compared, and found wrong.
		expect(passwordToVerify('x')).toBe('x');
		expect(passwordToVerify('x'.repeat(PASSWORD_MAX))).toBe('x'.repeat(PASSWORD_MAX));
	});

	it('is null for what could be nobody’s password, and never normalises text over the cap', async () => {
		expect(passwordToVerify('')).toBeNull();
		expect(passwordToVerify('x'.repeat(PASSWORD_MAX + 1))).toBeNull();
		let answer: string | null | undefined;

		const longest = await longestNormalised(() => {
			answer = passwordToVerify(FLOOD);
		});

		expect(answer).toBeNull();
		expect(longest).toBe(0);
	});
});
