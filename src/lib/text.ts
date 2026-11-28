// Text a person typed, made safe to show on one line next to other words: a display name (stored
// this way, see `checkName`), and anything put on a locked screen (a chat message, a name).

/**
 * Every format character that changes nothing visible (direction overrides and isolates,
 * zero-width spaces, the soft hyphen, …), but not those that are part of how something is drawn
 * and can neither start a line nor reorder anything: the zero-width non-joiner and joiner (a
 * family emoji, a rainbow flag, Persian and Indic words), the tag characters (the flags of
 * England, Scotland and Wales) and the Arabic, Syriac and Kaithi marks that are drawn.
 */
const DROPPED_FORMAT =
	/(?!\u200C|\u200D|[\u{E0020}-\u{E007F}\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}])\p{Cf}/gu;
/** Characters that draw as nothing and are not whitespace: Hangul and Braille blanks, U+FFFC. */
const BLANK = /[\u115F\u1160\u3164\uFFA0\u2800\uFFFC]/gu;
/**
 * The rest of what is never drawn and is not a format character (the combining grapheme joiner,
 * two Khmer vowels Unicode advises against, code points not yet assigned that will be invisible),
 * and every enclosing mark, which draws a circle, square or keycap over the character before it
 * and can be stacked over its neighbours. Kept: the variation selectors (what makes ❤ the red
 * emoji, and some Mongolian and Han letters what they are), the joiners and tags kept above, and
 * the keycap after a digit, # or * (the keycap emoji).
 */
const DROPPED_INVISIBLE =
	/(?<![0-9#*]\uFE0F?)\u20E3|(?!\u200C|\u200D|\u20E3|[\u180B-\u180D]|\u180F|[\uFE00-\uFE0F]|[\u{E0020}-\u{E007F}]|[\u{E0100}-\u{E01EF}])[\p{Default_Ignorable_Code_Point}\p{Me}]/gu;
/** A run of combining marks, with the joiners and tags that may stand between them. */
const MARK_RUN = /[\p{M}\p{Cf}]{5,}/gu;
/** No script puts more on one letter: Hebrew with a vowel, a dagesh and cantillation has four. */
const MARKS_PER_LETTER = 4;

/** Keeps the first `MARKS_PER_LETTER` combining marks of `run`; the keycap does not count. */
function capMarks(run: string): string {
	let marks = 0;
	return run.replace(/\p{M}/gu, (mark) =>
		mark === '\u20E3' || ++marks <= MARKS_PER_LETTER ? mark : ''
	);
}

/**
 * Text a person typed (a chat message, a display name), made fit for one line: every run of
 * whitespace (line breaks and the characters that draw as blank included) is one space; control
 * characters, the format characters that change nothing visible (direction overrides and
 * isolates, zero-width spaces) and the other invisible characters and enclosing marks
 * (`DROPPED_INVISIBLE`) are dropped; and no letter carries more than four combining marks.
 * Without this, text could draw what looks like a second line, or a second notification, under
 * its own, reverse the words after it, or pile marks over its neighbours. The format characters
 * that are part of how something is drawn stay (`DROPPED_FORMAT`).
 *
 * A display name is stored as this gives it (`checkName`), and gives itself back unchanged. A chat
 * message is stored as written and cleaned only for its notification.
 */
export function lockScreenText(typed: string): string {
	return (
		typed
			.replace(DROPPED_FORMAT, '')
			.replace(BLANK, ' ')
			.replace(DROPPED_INVISIBLE, '')
			// Line and paragraph separators are whitespace too: the words on each side stay apart.
			.replace(/\s+/gu, ' ')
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
 * fillers, the braille blank U+2800, the object placeholder U+FFFC), and not a mark, which only
 * draws on the letter before it. Text in every script has letters, digits or symbols besides its
 * marks; an accent, a vowel sign or a keycap sent alone has not.
 */
const VISIBLE = /[^\p{Z}\p{C}\p{M}\p{Default_Ignorable_Code_Point}\u2800\uFFFC]/u;

/** Whether `text` has at least one character that is drawn as something (`VISIBLE`). */
export function hasVisible(text: string): boolean {
	return VISIBLE.test(text);
}
