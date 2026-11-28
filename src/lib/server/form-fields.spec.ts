import { describe, expect, it } from 'vitest';
import { fieldAtFault, text, usernameAsTyped } from '#lib/server/form-fields.ts';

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

describe('text', () => {
	it('is the posted field, and nothing for one that is missing or a file', () => {
		const form = new FormData();
		form.set('name', ' Ana ');
		form.set('photo', new Blob(['x']));

		expect(text(form, 'name')).toBe(' Ana ');
		expect(text(form, 'photo')).toBe('');
		expect(text(form, 'absent')).toBe('');
	});
});

describe('usernameAsTyped', () => {
	it('is what was typed, unless that is too long to be looked at as a username', () => {
		expect(usernameAsTyped(' Ana.M ')).toBe(' Ana.M ');
		expect(usernameAsTyped('a'.repeat(256))).toBe('a'.repeat(256));
		expect(usernameAsTyped('a'.repeat(257))).toBe('');
	});
});
