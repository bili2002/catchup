import { describe, expect, it } from 'vitest';
import { fieldAtFault } from '#lib/field-at-fault.ts';

describe('fieldAtFault', () => {
	it('names the field a refusal is about', () => {
		expect(fieldAtFault('name_empty')).toBe('name');
		expect(fieldAtFault('name_too_long')).toBe('name');
		expect(fieldAtFault('username_taken')).toBe('username');
		expect(fieldAtFault('username_mixed_scripts')).toBe('username');
		expect(fieldAtFault('password_too_short')).toBe('password');
		expect(fieldAtFault('password_is_name')).toBe('password');
	});

	it('names none for a refusal that is about the whole form', () => {
		for (const code of ['refused', 'invite_invalid', 'reset_invalid', 'already_set', 'wrong']) {
			expect(fieldAtFault(code)).toBeNull();
		}
	});
});
