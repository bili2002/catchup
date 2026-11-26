import { err, ok, type Result } from '#lib/server/result.ts';

export type PhoneErrorCode = 'no_country_code' | 'invalid';

/**
 * Turns what a person typed into E.164 ("+15550100"). Spaces, dashes, dots and brackets are
 * dropped and a leading `00` becomes `+`. Call it only with something to normalise: an empty
 * field means "no phone" and is the caller's case.
 */
export function normalisePhone(input: string): Result<string, PhoneErrorCode> {
	let value = input.replace(/[\s\-().[\]]/g, '');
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
