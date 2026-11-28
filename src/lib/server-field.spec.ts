import { describe, expect, it } from 'vitest';
import { fieldsAnswer, ServerField } from '#lib/server-field.svelte.ts';

describe('ServerField', () => {
	it('starts as stored, or as typed when a refusal drew the page', () => {
		expect(new ServerField('Ana').value).toBe('Ana');
		expect(new ServerField('', '555 0100').value).toBe('555 0100');
	});

	it('follows a change of the stored value while untouched, and again after it took one', () => {
		const field = new ServerField('Ana');

		field.follow('Ana Moved');
		expect(field.value).toBe('Ana Moved');
		field.follow('Ana Moved Again');
		expect(field.value).toBe('Ana Moved Again');
	});

	it('keeps what is being typed when the stored value changes', () => {
		const field = new ServerField('Ana');
		field.value = 'Ana typ';

		field.follow('Ana Moved');

		expect(field.value).toBe('Ana typ');
	});

	it('does nothing when the data is refreshed with the same stored value', () => {
		const field = new ServerField('+15550100', '555 0100');

		field.follow('+15550100');

		expect(field.value).toBe('555 0100');
	});

	it('keeps a refused value when the stored value changes: it is waiting to be put right', () => {
		const field = new ServerField('', '555 0100');

		field.follow('+15550199');

		expect(field.value).toBe('555 0100');
	});

	it('takes the stored value from the answer when it still holds what was sent', () => {
		const field = new ServerField('+15550100');
		field.value = '+1 555 0177';

		field.answered('+1 555 0177', '+15550177');

		expect(field.value).toBe('+15550177');
	});

	it('keeps what was typed after the post went', () => {
		const field = new ServerField('Ana');
		field.value = 'Ana M';

		field.answered('Ana Renamed', 'Ana Renamed');

		expect(field.value).toBe('Ana M');
	});

	it('stays as typed when refused, and does not follow the data until it is saved', () => {
		const field = new ServerField('+15550100');
		field.value = '555 0123';

		field.answered('555 0123', '+15550100', '555 0123');
		expect(field.value).toBe('555 0123');
		field.follow('+15550199');
		expect(field.value).toBe('555 0123');
	});

	it('a data refresh that still holds the row from before the save does not take the saved value back', () => {
		// The answer arrives; the refresh that went with it was batched with another and applied
		// nothing. The data is as it was when the page loaded.
		const field = new ServerField('Ana');
		field.value = 'Ana Renamed';
		field.answered('Ana Renamed', 'Ana Renamed');

		field.follow('Ana');

		expect(field.value).toBe('Ana Renamed');
	});

	it('after a save, follows the data again once the saved value has arrived in it', () => {
		const field = new ServerField('Ana');
		field.value = 'Ana Renamed';
		field.answered('Ana Renamed', 'Ana Renamed');

		field.follow('Ana Renamed');
		field.follow('Ana Moved');

		expect(field.value).toBe('Ana Moved');
	});

	it('takes the stored value of an answer even when the data refreshed first', () => {
		const field = new ServerField('+15550100');
		field.value = '+1 555 0177';
		// The save's own refresh landed before the answer was handed over: the field is being
		// edited (it holds what was sent, not what it took), so it is left alone.
		field.follow('+15550177');
		expect(field.value).toBe('+1 555 0177');

		field.answered('+1 555 0177', '+15550177');

		expect(field.value).toBe('+15550177');
	});
});

describe('fieldsAnswer', () => {
	const keys = ['displayName', 'phone'] as const;

	it('reads the stored row of a success', () => {
		expect(
			fieldsAnswer(
				{
					type: 'success',
					status: 200,
					location: '/settings',
					data: { saved: true, profile: { displayName: 'Ana', phone: '' } }
				},
				keys
			)
		).toEqual({ stored: { displayName: 'Ana', phone: '' }, refused: {} });
	});

	it('reads the stored row and what was refused of a refusal', () => {
		expect(
			fieldsAnswer(
				{
					type: 'failure',
					status: 400,
					location: '/settings',
					data: {
						typed: { phone: '555 0100' },
						errors: { phone: 'Add your country code, e.g. +44' },
						profile: { displayName: 'Ana M', phone: '' }
					}
				},
				keys
			)
		).toEqual({ stored: { displayName: 'Ana M', phone: '' }, refused: { phone: '555 0100' } });
	});

	it('leaves out what is not a string, and reads nothing from other answers', () => {
		expect(
			fieldsAnswer(
				{
					type: 'success',
					status: 200,
					location: '/settings',
					data: { profile: { displayName: 7, phone: null } }
				},
				keys
			)
		).toEqual({ stored: {}, refused: {} });
		expect(fieldsAnswer({ type: 'success', status: 200, location: '/settings' }, keys)).toEqual({
			stored: {},
			refused: {}
		});
		expect(
			fieldsAnswer(
				{ type: 'success', status: 200, location: '/settings', data: { profile: 'Ana' } },
				keys
			)
		).toEqual({
			stored: {},
			refused: {}
		});
		expect(fieldsAnswer({ type: 'redirect', status: 303, location: '/settings' }, keys)).toEqual({
			stored: {},
			refused: {}
		});
		expect(
			fieldsAnswer({ type: 'error', status: 500, error: { status: 500, message: 'Broken' } }, keys)
		).toEqual({ stored: {}, refused: {} });
	});
});
