// Text a person typed, made safe to show on one line next to other words: a display name (stored
// this way, see `checkName`), and anything put on a locked screen (a chat message, a name).

/**
 * The characters that are never seen but are part of how something is drawn, and can neither
 * start a line nor reorder anything: the zero-width non-joiner and joiner (a family emoji, a
 * rainbow flag, Persian and Indic words), the Mongolian variation selectors and vowel separator
 * (the shape of a Mongolian letter), the variation selectors (what makes ❤ the red emoji, and some
 * Han characters the variant they are) and the tag characters (the flags of England, Scotland and
 * Wales). Alternatives rather than one class: a joiner inside a class reads as a joined sequence.
 */
const KEPT = String.raw`\u200C|\u200D|[\u180B-\u180F]|[\uFE00-\uFE0F]|[\u{E0020}-\u{E007F}]|[\u{E0100}-\u{E01EF}]`;
/** Characters that draw as nothing and are not whitespace: Hangul and Braille blanks, U+FFFC… */
const BLANK_CHARS = String.raw`\u115F\u1160\u3164\uFFA0\u2800\uFFFC\u{1D159}`;

/**
 * Every format character that changes nothing visible (direction overrides and isolates,
 * zero-width spaces, the soft hyphen, …), but not those in `KEPT`, nor the Arabic, Syriac and
 * Kaithi marks that are drawn.
 */
const DROPPED_FORMAT = new RegExp(
	String.raw`(?!${KEPT}|[\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}])\p{Cf}`,
	'gu'
);
const BLANK = new RegExp(`[${BLANK_CHARS}]`, 'gu');
/**
 * The rest of what is never drawn and is not a format character (the combining grapheme joiner,
 * two Khmer vowels Unicode advises against, code points not yet assigned that will be invisible),
 * and every enclosing mark, which draws a circle, square or keycap over the character before it
 * and can be stacked over its neighbours. Kept: `KEPT`, and the keycap after a digit, # or * (the
 * keycap emoji).
 */
const DROPPED_INVISIBLE = new RegExp(
	String.raw`(?<![0-9#*]\uFE0F?)\u20E3|(?!${KEPT}|\u20E3)[\p{Default_Ignorable_Code_Point}\p{Me}]`,
	'gu'
);
/** Whitespace, and the separators JavaScript does not count as such: NEL and U+001C–U+001F. */
// eslint-disable-next-line no-control-regex -- the separators U+001C–U+001F are the point
const SPACING = /[\s\u0085\u001C-\u001F]+/gu;
/** A run of combining marks, with the joiners and tags that may stand between them. */
const MARK_RUN = /[\p{M}\p{Cf}]{5,}/gu;
/**
 * The most non-spacing marks kept on one letter. Ordinary writing stacks no more: Hebrew with a
 * vowel, a dagesh, a shin dot and cantillation has four. Spacing marks (the vowel signs of
 * Burmese, Sinhala, Tamil, Khmer, …) sit beside the letter, not over it, and are not counted.
 */
const MARKS_PER_LETTER = 4;

/** Keeps the first `MARKS_PER_LETTER` non-spacing marks of `run`. */
function capMarks(run: string): string {
	let marks = 0;
	return run.replace(/\p{Mn}/gu, (mark) => (++marks <= MARKS_PER_LETTER ? mark : ''));
}

/**
 * Text a person typed (a chat message, a display name), made fit for one line: every run of
 * whitespace (line breaks, the other separators and the characters that draw as blank included)
 * is one space; half a surrogate pair, control characters, the format characters that change
 * nothing visible (direction overrides and isolates, zero-width spaces) and the other invisible
 * characters and enclosing marks (`DROPPED_INVISIBLE`) are dropped; and no letter carries more
 * than four non-spacing marks. Without this, text could draw what looks like a second line, or a
 * second notification, under its own, reverse the words after it, or pile marks over its
 * neighbours. What is part of how something is drawn stays (`KEPT`).
 *
 * A display name is stored as this gives it (`checkName`), and gives itself back unchanged. A chat
 * message is stored as written and cleaned only for its notification.
 */
export function lockScreenText(typed: string): string {
	return (
		typed
			// Half a surrogate pair: SQLite would store U+FFFD in its place.
			.replace(/\p{Cs}/gu, '')
			.replace(DROPPED_FORMAT, '')
			.replace(BLANK, ' ')
			.replace(DROPPED_INVISIBLE, '')
			// Line and paragraph separators are whitespace too: the words on each side stay apart.
			.replace(SPACING, ' ')
			.replace(/\p{Cc}/gu, '')
			.replace(/ {2,}/g, ' ')
			.trim()
			// Last: a dropped character between two runs of marks makes them one.
			.replace(MARK_RUN, capMarks)
	);
}

/**
 * Something a person would see: not a space, not a control, format, private-use or unassigned
 * character, not a character that is drawn as nothing (zero-width joiners, variation selectors,
 * `BLANK_CHARS`), and not a mark, which only draws on the letter before it. Text in every script
 * has letters, digits or symbols besides its marks; an accent, a vowel sign or a keycap sent alone
 * has not.
 */
const VISIBLE = new RegExp(
	String.raw`[^\p{Z}\p{C}\p{M}\p{Default_Ignorable_Code_Point}${BLANK_CHARS}]`,
	'u'
);

/** Whether `text` has at least one character that is drawn as something (`VISIBLE`). */
export function hasVisible(text: string): boolean {
	return VISIBLE.test(text);
}
