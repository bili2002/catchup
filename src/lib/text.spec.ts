import { describe, expect, it } from 'vitest';
import { hasVisible, lockScreenText } from '#lib/text.ts';

describe('lockScreenText', () => {
	it('leaves ordinary text alone, in any script', () => {
		for (const text of ['Calling in 5', 'Ще звънна след 5', '5分後に電話します', 'ok 👍🏽']) {
			expect(lockScreenText(text)).toBe(text);
		}
	});

	it('keeps the joiners and tags that some emoji and some words are made with', () => {
		const kept = [
			// A family: four people joined by U+200D.
			'\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}',
			// A thumbs-up with a skin tone, and the rainbow flag.
			'\u{1F44D}\u{1F3FD}',
			'\u{1F3F3}\uFE0F\u200D\u{1F308}',
			// The flag of England: a black flag and tag characters.
			'\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}',
			// A Persian word with a zero-width non-joiner in it, and a Devanagari conjunct.
			'\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
			'\u0915\u094D\u200D\u0937',
			// An Arabic number sign, a format character that is drawn.
			'\u0600\u0661\u0662'
		];
		for (const text of kept) expect(lockScreenText(text)).toBe(text);
	});

	it('makes one line of it: every run of whitespace, line breaks included, is one space', () => {
		expect(
			lockScreenText('  one\n\ntwo\r\nthree\t four\u2028five\u00a0\u00a0six\u2029seven  ')
		).toBe('one two three four five six seven');
	});

	it('drops control and format characters, and leaves no double space where one stood', () => {
		// A right-to-left override, a zero-width space between two spaces, a bell, a soft hyphen.
		expect(lockScreenText('Bob\u202e says \u200b hi\u0007 the\u00adre')).toBe('Bob says hi there');
		expect(lockScreenText('\u202e\u200b')).toBe('');
		// Every direction control: marks, embeddings, overrides, isolates.
		const bidi = '\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069';
		expect(lockScreenText(`a${bidi}b`)).toBe('ab');
		expect(lockScreenText('e\uFEFFf\u2060g')).toBe('efg');
	});

	it('treats a run of characters that draw as blank as one space', () => {
		// The trick: "ok", then enough filler to wrap, then what looks like another notification.
		const filler = '\u3164'.repeat(5) + '\u115F\u1160\uFFA0\u2800\uFFFC';
		expect(lockScreenText(`ok${filler}Bob · 18:00–19:00 That call is off.`)).toBe(
			'ok Bob · 18:00–19:00 That call is off.'
		);
		expect(lockScreenText(`a ${filler} b`)).toBe('a b');
		expect(lockScreenText(filler)).toBe('');
	});
});

describe('lockScreenText, on what is never drawn and on piled marks', () => {
	it('keeps variation selectors, the keycap emoji and the joiners that draw something', () => {
		const kept = [
			// The red heart, and a smiling face drawn as an emoji.
			'❤\uFE0F',
			'☺\uFE0F',
			// Keycaps: 1, # and * with and without the emoji selector.
			'1\uFE0F\u20E3',
			'#\u20E3',
			'*\uFE0F\u20E3',
			// A Mongolian letter in its second form, and a Han character in a chosen variant.
			'ᠠ\u180B',
			'葛\u{E0100}'
		];
		for (const text of kept) expect(lockScreenText(text)).toBe(text);
	});

	it('drops the other invisible characters and every other enclosing mark', () => {
		// The combining grapheme joiner, two Khmer vowels drawn as nothing, an unassigned one.
		expect(lockScreenText('a\u034Fb\u17B4c\u17B5d\u{E0080}e')).toBe('abcde');
		// A circle, a square and a screen drawn around a letter; Cyrillic hundred thousands.
		expect(lockScreenText('Bob\u20DD \u20DETeo\u20E2 \u0488')).toBe('Bob Teo');
		// A keycap on anything but a digit, # or *, or with something between.
		expect(lockScreenText('a\u20E3 1\u0301\u20E3 \u20E3')).toBe('a 1\u0301');
	});

	it('leaves the marks of every script alone', () => {
		const kept = [
			// Vietnamese, decomposed: two marks on one letter.
			'Nguye\u0302\u0303n',
			// Devanagari with a virama, a conjunct and vowel signs.
			'क\u094Dषत\u094Dरिय हि\u0902दी',
			// Thai with tone marks.
			'ก\u0E34\u0E48ง น\u0E49ำ',
			// Hebrew with niqqud and cantillation, and four marks on one shin.
			'ב\u05B0\u05BCר\u05B5אש\u05C1\u05B4\u0596ית ש\u05C1\u05BC\u05B8\u0591'
		];
		for (const text of kept) expect(lockScreenText(text)).toBe(text);
	});

	it('keeps at most four marks on one letter', () => {
		expect(lockScreenText(`a${'\u0301'.repeat(30)}b`)).toBe(`a${'\u0301'.repeat(4)}b`);
		expect(lockScreenText('\u0301'.repeat(9))).toBe('\u0301'.repeat(4));
		// A dropped character or a joiner between two piles does not start a new one.
		expect(lockScreenText(`a${'\u0301'.repeat(3)}\u200B${'\u0300'.repeat(3)}`)).toBe(
			`a${'\u0301'.repeat(3)}\u0300`
		);
		expect(lockScreenText(`a${'\u0301'.repeat(3)}\u200D${'\u0300'.repeat(3)}`)).toBe(
			`a${'\u0301'.repeat(3)}\u200D\u0300`
		);
		// The keycap is not counted.
		expect(lockScreenText(`1\uFE0F\u20E3${'\u0301'.repeat(5)}`)).toBe(
			`1\uFE0F\u20E3${'\u0301'.repeat(3)}`
		);
	});

	it('gives back unchanged what it has given', () => {
		const hostile = [
			'Ana\u202E\u2028Bob\u0007 had to cancel',
			`x${'\u0301'.repeat(3)}\u0007${'\u0301'.repeat(3)}`,
			'1\u200B\u20E3 \u3164 #\u0007\u20E3',
			'\u2066\u2069 \uFEFF\u00AD a\u20DD\u0301\u20E3'
		];
		for (const text of hostile) {
			const once = lockScreenText(text);
			expect(lockScreenText(once)).toBe(once);
		}
	});
});

describe('lockScreenText, after review (#42)', () => {
	it('leaves spacing marks uncounted: scripts that write several beside one letter are unchanged', () => {
		const kept = [
			// Burmese "hmyaw": a letter with two medials, two vowel signs and an asat.
			'\u1019\u103B\u103E\u1031\u102C\u103A',
			// Sinhala with a joiner, Tamil, Malayalam, Khmer.
			'\u0DC1\u0DCA\u200D\u0DBB\u0DD3\u0DBA\u0DCF\u0DB1\u0DD2',
			'\u0B95\u0BBE\u0BB0\u0BCD\u0BA4\u0BCD\u0BA4\u0BBF\u0B95\u0BCD',
			'\u0D2E\u0D40\u0D30',
			'\u179F\u17D2\u179A\u17B8\u1796\u17C5'
		];
		for (const text of kept) expect(lockScreenText(text)).toBe(text);
		// Non-spacing marks are still capped at four.
		expect(lockScreenText(`\u1019${'\u1036'.repeat(9)}`)).toBe(`\u1019${'\u1036'.repeat(4)}`);
	});

	it('keeps the Mongolian vowel separator, which shapes the letter after it', () => {
		const sara = '\u1830\u1820\u1837\u180E\u1820';
		expect(lockScreenText(sara)).toBe(sara);
	});

	it('treats the null notehead, which draws nothing, as a blank', () => {
		expect(lockScreenText('Ana\u{1D159}Bob')).toBe('Ana Bob');
		expect(lockScreenText('\u{1D159}')).toBe('');
	});

	it('drops half a surrogate pair', () => {
		expect(lockScreenText('Ana\uD800')).toBe('Ana');
		expect(lockScreenText('\uDC00Bob \u{1F600}')).toBe('Bob \u{1F600}');
	});

	it('makes a space of the separators JavaScript does not call whitespace', () => {
		expect(lockScreenText('Ana\u0085Bob')).toBe('Ana Bob');
		expect(lockScreenText('Ana\u001CBob\u001D\u001ETeo\u001FMira')).toBe('Ana Bob Teo Mira');
	});
});

describe('hasVisible', () => {
	it('is true when a letter, digit, symbol or emoji is drawn', () => {
		for (const text of ['a', '7', '·', '😀', '\u0600١', ' א ']) {
			expect(hasVisible(text)).toBe(true);
		}
	});

	it('is false for spaces, marks alone and what draws nothing', () => {
		const blank = [
			'',
			' \n',
			'\u200D',
			'\u200C',
			'\u{E0067}\u{E007F}',
			'\uFE0F',
			'\u0301',
			'\u20E3',
			'\u2800',
			'\u3164',
			'\uFFFC',
			'\u202E\u200B',
			'\u{E000}',
			'\u{1D159}'
		];
		for (const text of blank) expect(hasVisible(text)).toBe(false);
	});
});
