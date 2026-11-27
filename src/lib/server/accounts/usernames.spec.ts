import { describe, expect, it } from 'vitest';
import {
	checkUsername,
	isUsernameShaped,
	normaliseUsername
} from '#lib/server/accounts/usernames.ts';

const refusal = (typed: string) => {
	const checked = checkUsername(typed);
	return checked.ok ? `accepted as ${checked.value}` : checked.error.code;
};

describe('normaliseUsername', () => {
	it.each([
		['Maria.P', 'maria.p'],
		['  maria.p \n', 'maria.p'],
		['МАРИЯ', 'мария'],
		// Full-width letters, as a keyboard in another input mode types them.
		['ＡＮＡ', 'ana'],
		// "é" as one character and as "e" plus a combining accent are the same username.
		['Amélie', 'amélie'],
		['Amélie', 'amélie'],
		// The long s and the Kelvin sign are compatibility forms of "s" and "K".
		['ſam', 'sam'],
		['Kim', 'kim']
	])('stores %j as %j', (typed, stored) => {
		expect(normaliseUsername(typed)).toBe(stored);
	});

	it('gives the same result when applied twice', () => {
		for (const typed of ['İstanbul', 'ǅemal', 'ＡＮＡ', 'Amélie', ' Straße ', 'ﬁona']) {
			const once = normaliseUsername(typed);
			expect(normaliseUsername(once)).toBe(once);
		}
	});
});

describe('checkUsername', () => {
	it.each([
		['maria.p', 'maria.p'],
		['мария', 'мария'],
		['  Maria_P-2 ', 'maria_p-2'],
		['ana2026', 'ana2026'],
		['2026ana', '2026ana'],
		['मारिया', 'मारिया'],
		// Two scripts, neither of them Latin: nothing here looks like something else.
		['αβγдеж', 'αβγдеж'],
		['abc', 'abc'],
		['a'.repeat(20), 'a'.repeat(20)]
	])('accepts %j as %j', (typed, stored) => {
		expect(checkUsername(typed)).toEqual({ ok: true, value: stored });
	});

	it('counts characters as a person sees them, not as UTF-16 units', () => {
		// Deseret letters are two UTF-16 units each.
		expect(refusal('𐐷'.repeat(20))).toBe(`accepted as ${'𐐷'.repeat(20)}`);
		expect(refusal('𐐷'.repeat(21))).toBe('username_length');
		expect(refusal('𐐷'.repeat(2))).toBe('username_length');
	});

	it.each([
		['', 'username_empty'],
		['   ', 'username_empty'],
		['an', 'username_length'],
		['a'.repeat(21), 'username_length'],
		['ana b', 'username_characters'],
		['ana@home', 'username_characters'],
		['ana!', 'username_characters'],
		// Zero-width joiner and zero-width space: invisible, so two names would look the same.
		['an‍a', 'username_characters'],
		['an​a', 'username_characters'],
		['ana🙂', 'username_characters'],
		['.ana', 'username_start'],
		['_ana', 'username_start'],
		['-ana', 'username_start'],
		// A combining accent with nothing before it to sit on.
		['́ana', 'username_start'],
		['🙂ana', 'username_start']
	])('refuses %j as %s', (typed, code) => {
		expect(refusal(typed)).toBe(code);
	});

	it('refuses Latin letters mixed with another script', () => {
		// The second letter is a Cyrillic "а": it looks like the Latin one and would never be
		// typed again.
		expect(refusal('mаria')).toBe('username_mixed_scripts');
		expect(refusal('anaα')).toBe('username_mixed_scripts');
		// A digit of another script counts too; 0–9, dot, dash and accents do not.
		expect(refusal('ana١')).toBe('username_mixed_scripts');
		expect(refusal('amélie-2.0')).toBe('accepted as amélie-2.0');
	});

	it.each(['admin', 'Admin', 'SUPPORT', ' catchup ', 'ＣＡＴＣＨＵＰ'])(
		'answers "taken" for the reserved name %j',
		(typed) => {
			expect(checkUsername(typed)).toEqual({
				ok: false,
				error: { code: 'username_taken', message: 'That one is taken. Pick another' }
			});
		}
	);

	it('says how to fix what is wrong, in plain words', () => {
		const message = (typed: string) => {
			const checked = checkUsername(typed);
			return checked.ok ? null : checked.error.message;
		};
		expect(message('')).toBe('Pick a username');
		expect(message('an')).toBe('Usernames are 3 to 20 characters');
		expect(message('ana b')).toBe('No spaces or @: letters, numbers, dot, dash');
		expect(message('.ana')).toBe('Start with a letter or a number');
		expect(message('mаria')).toBe("Use one alphabet: don't mix Latin letters with another");
	});
});

describe('isUsernameShaped', () => {
	it('is true for anything somebody could have, reserved names included', () => {
		expect(isUsernameShaped('maria.p')).toBe(true);
		// Reserved names are nobody's, but they are looked up and limited like any unknown one.
		expect(isUsernameShaped('admin')).toBe(true);
	});

	it('is false for what could never be stored', () => {
		for (const username of ['', 'an', 'a'.repeat(21), 'ana b', '.ana', 'mаria']) {
			expect(isUsernameShaped(username)).toBe(false);
		}
	});
});
