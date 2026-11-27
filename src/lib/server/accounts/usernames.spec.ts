import { describe, expect, it } from 'vitest';
import { FLOOD, longestNormalised } from '#lib/server/accounts/fixtures.ts';
import {
	checkUsername,
	isUsernameShaped,
	normaliseUsername,
	USERNAME_MAX_TYPED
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
		['Ame\u0301lie', 'amélie'],
		['Amélie', 'amélie'],
		// The long s and the Kelvin sign are compatibility forms of "s" and "K".
		['\u017fam', 'sam'],
		['\u212aim', 'kim'],
		// Lower-casing leaves "j" plus a combining caron, which only a second pass makes the one
		// character a person types later.
		['J\u030can', '\u01f0an']
	])('stores %j as %j', (typed, stored) => {
		expect(normaliseUsername(typed)).toBe(stored);
	});

	it('gives the same result when applied twice', () => {
		for (const typed of ['İstanbul', 'ǅemal', 'ＡＮＡ', 'Ame\u0301lie', ' Straße ', 'ﬁona']) {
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
		['an\u200da', 'username_characters'],
		['an\u200ba', 'username_characters'],
		['ana🙂', 'username_characters'],
		['.ana', 'username_start'],
		['_ana', 'username_start'],
		['-ana', 'username_start'],
		// A combining accent with nothing before it to sit on.
		['\u0301ana', 'username_start'],
		['🙂ana', 'username_start']
	])('refuses %j as %s', (typed, code) => {
		expect(refusal(typed)).toBe(code);
	});

	it.each([
		// What an emoji keyboard gives for the circled M and the information sign: a letter and an
		// invisible variation selector.
		['\u24c2\ufe0faria', 'm + U+FE0F + aria, which looks like "maria"'],
		['\u2139\ufe0fnfo', 'i + U+FE0F + nfo, which looks like "info"'],
		['1\ufe0f\u20e3ab', 'the keycap-one emoji, then ab'],
		['maria\ufe0f', 'maria with a variation selector after it'],
		['ma\u034fria', 'maria with a combining grapheme joiner inside'],
		['\u043c\u0430\u0440\u0438\u044f\u1160', 'a Cyrillic name with a Hangul filler after it'],
		['\u043c\u0430\u0440\u0438\u044f\u3164', 'the same with the other Hangul filler'],
		['\u115fmaria', 'a Hangul filler first'],
		['mar\u00adia', 'a soft hyphen inside'],
		['mar\u2060ia', 'a word joiner inside'],
		['maria\u{e0100}', 'a variation selector from the supplementary plane']
	])('refuses %j (%s): invisible characters make two names look the same', (typed) => {
		expect(refusal(typed)).toBe('username_characters');
		expect(isUsernameShaped(normaliseUsername(typed))).toBe(false);
	});

	it.each([
		['1\u20e3ab', 'a digit in a keycap, with no variation selector'],
		['ab\u20ddcd', 'a letter in a circle'],
		['ab\u20decd', 'a letter in a square'],
		['abc\u0488', 'a Cyrillic "hundred thousands" sign around a letter'],
		['abcd\u20e3', 'a keycap around the last letter']
	])('refuses %j (%s): enclosing marks are never part of a name', (typed) => {
		expect(refusal(typed)).toBe('username_characters');
		expect(isUsernameShaped(normaliseUsername(typed))).toBe(false);
	});

	it('refuses every enclosing mark there is, wherever it stands after the first character', () => {
		const enclosing = /\p{Me}/u;
		const accepted: string[] = [];
		let tried = 0;
		for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
			if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
			const character = String.fromCodePoint(codePoint);
			if (!enclosing.test(character)) continue;
			tried++;
			for (const typed of [`ab${character}cd`, `abcd${character}`, `${character}abcd`]) {
				if (refusal(typed) !== 'username_characters') accepted.push(codePoint.toString(16));
			}
		}

		expect(tried).toBeGreaterThanOrEqual(13);
		expect(accepted).toEqual([]);
	});

	it.each([
		// Typed with the accent as a character of its own; stored as the one composed letter.
		['a decomposed e-acute', 'ame\u0301lie', 'am\u00e9lie'],
		['Vietnamese typed as letter, circumflex, tilde', 'nguye\u0302\u0303n', 'nguy\u1ec5n'],
		// No composed form exists for these, so the accent stays a mark (Mn) in what is stored.
		['an accent with no composed letter', 'x\u0301avi', 'x\u0301avi'],
		[
			'Thai, whose vowels and tones are marks (Mn)',
			'\u0e21\u0e32\u0e40\u0e23\u0e35\u0e22',
			'\u0e21\u0e32\u0e40\u0e23\u0e35\u0e22'
		],
		[
			'Devanagari, whose vowel signs are marks (Mc)',
			'\u092e\u093e\u0930\u093f\u092f\u093e',
			'\u092e\u093e\u0930\u093f\u092f\u093e'
		],
		[
			'Hebrew with its vowel points (Mn)',
			'\u05de\u05b4\u05e8\u05b0\u05d9\u05b8\u05dd',
			'\u05de\u05b4\u05e8\u05b0\u05d9\u05b8\u05dd'
		]
	])('still accepts ordinary combining marks: %s', (_what, typed, stored) => {
		expect(checkUsername(typed)).toEqual({ ok: true, value: stored });
		// And each of these really does hold, or was typed with, a non-spacing or spacing mark.
		expect(typed).toMatch(/[\p{Mn}\p{Mc}]/u);
	});

	it('never stores a character Unicode says is drawn as nothing, and refuses every one inside a name', () => {
		const invisible = /\p{Default_Ignorable_Code_Point}/u;
		const acceptedInside: string[] = [];
		const stored: string[] = [];
		let tried = 0;
		for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
			// Surrogates are not characters.
			if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
			const character = String.fromCodePoint(codePoint);
			if (!invisible.test(character)) continue;
			tried++;
			if (checkUsername(`ab${character}cd`).ok) acceptedInside.push(codePoint.toString(16));
			for (const typed of [`abcd${character}`, `${character}abcd`]) {
				const checked = checkUsername(typed);
				if (checked.ok && checked.value !== 'abcd') stored.push(codePoint.toString(16));
			}
		}

		expect(tried).toBeGreaterThan(4000);
		expect(acceptedInside).toEqual([]);
		// At either end one is refused too, or (U+FEFF, which is trimmed like a space) dropped.
		expect(stored).toEqual([]);
		expect(checkUsername('\ufeffabcd\ufeff')).toEqual({ ok: true, value: 'abcd' });
	});

	it.each([
		['Latin', 'maria.p'],
		['accented Latin', 'amélie'],
		['Cyrillic', 'мария'],
		['Greek', 'μαρία'],
		['Hebrew with its vowel points', 'מִרְיָם'],
		['Arabic', 'مريم'],
		['Thai', 'มาเรีย'],
		['Devanagari', 'मारिया'],
		['Han', '玛丽亚'],
		['hiragana', 'まりあ'],
		['katakana with a long-vowel mark', 'マリー'],
		['Hangul', '마리아']
	])('still accepts an ordinary %s name', (_script, typed) => {
		expect(checkUsername(typed)).toEqual({ ok: true, value: typed.normalize('NFKC') });
	});

	it('refuses by its length as typed, without normalising it, text longer than a username can need', async () => {
		let checked: ReturnType<typeof checkUsername> | undefined;

		const longest = await longestNormalised(() => {
			checked = checkUsername(FLOOD);
		});

		expect(checked).toEqual({
			ok: false,
			error: { code: 'username_length', message: 'Usernames are 3 to 20 characters' }
		});
		expect(longest).toBe(0);
		expect(USERNAME_MAX_TYPED).toBe(256);
		// At the cap it is looked at like any other text (and is too long as a username too).
		expect(refusal('a'.repeat(USERNAME_MAX_TYPED))).toBe('username_length');
		expect(refusal(` ${'a'.repeat(USERNAME_MAX_TYPED)}`)).toBe('username_length');
	});

	it('loses no real username to that cap: twenty characters typed the long way are accepted', () => {
		// A Hangul syllable typed as its three letters composes to one character.
		const typed = '\u1112\u1161\u11ab'.repeat(20);

		expect(typed).toHaveLength(60);
		expect(checkUsername(typed)).toEqual({ ok: true, value: '\ud55c'.repeat(20) });
		// Padded with spaces up to the cap it is still the same username.
		expect(checkUsername(typed.padEnd(USERNAME_MAX_TYPED, ' ')).ok).toBe(true);
	});

	it('refuses Latin letters mixed with another script', () => {
		// The second letter is a Cyrillic "а": it looks like the Latin one and would never be
		// typed again.
		expect(refusal('m\u0430ria')).toBe('username_mixed_scripts');
		expect(refusal('anaα')).toBe('username_mixed_scripts');
		// A digit of another script counts too; 0–9, dot, dash and accents do not.
		expect(refusal('ana\u0661')).toBe('username_mixed_scripts');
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
		expect(message('m\u0430ria')).toBe("Use one alphabet: don't mix Latin letters with another");
	});
});

describe('isUsernameShaped', () => {
	it('is true for anything somebody could have, reserved names included', () => {
		expect(isUsernameShaped('maria.p')).toBe(true);
		// Reserved names are nobody's, but they are looked up and limited like any unknown one.
		expect(isUsernameShaped('admin')).toBe(true);
	});

	it('is false for what could never be stored', () => {
		for (const username of ['', 'an', 'a'.repeat(21), 'ana b', '.ana', 'm\u0430ria']) {
			expect(isUsernameShaped(username)).toBe(false);
		}
	});
});
