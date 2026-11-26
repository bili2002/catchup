import { err, ok, type Result } from '#lib/server/result.ts';

export type PhoneErrorCode = 'no_country_code' | 'invalid';

/**
 * Turns what a person typed or pasted into E.164 ("+15550100"). Spaces, dashes of every kind,
 * dots, slashes, brackets and invisible formatting marks are dropped; a leading `00` becomes `+`;
 * a bracketed `(0)` straight after the country code ("+44 (0)20 ...") is dropped, because that
 * zero is dialled only inside the country. Call it only with something to normalise: an empty
 * field means "no phone" and is the caller's case.
 */
export function normalisePhone(input: string): Result<string, PhoneErrorCode> {
	let value = input
		// Invisible marks (direction marks and the like) that come along when a number is copied.
		.replace(/\p{Cf}/gu, '')
		.replace(/^(\s*(?:\+|00)\s*\d{1,3})\s*\(0\)/, '$1')
		.replace(/[\s\p{Pd}().[\]/]/gu, '');
	if (value.startsWith('00')) value = '+' + value.slice(2);
	if (!/^\+?\d+$/.test(value)) {
		return err('invalid', "That doesn't look like a phone number");
	}
	if (!value.startsWith('+')) {
		return err('no_country_code', 'Add your country code, e.g. +44');
	}
	// E.164: a country code never starts with 0, and 15 digits at most. The shortest real numbers,
	// country code included, have 7.
	if (!/^\+[1-9]\d{6,14}$/.test(value)) {
		return err('invalid', "That doesn't look like a phone number");
	}
	return ok(value);
}
