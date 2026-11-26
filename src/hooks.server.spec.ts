import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleError } from './hooks.server.ts';

type Input = Parameters<typeof handleError>[0];

const event = {
	request: new Request('http://localhost/slots/abc', { method: 'POST' }),
	url: new URL('http://localhost/slots/abc')
} as Input['event'];

describe('handleError', () => {
	afterEach(() => vi.restoreAllMocks());

	it('logs an unexpected error under a reference and shows only that reference', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const cause = new Error('SQLITE_BUSY: database is locked');

		const shown = await handleError({ kind: 'unknown', error: cause, event });

		expect(shown?.ref).toMatch(/^[0-9A-F]{6}$/);
		expect(shown?.message).toBe(`Something broke on our side (ref ${shown?.ref})`);
		expect(JSON.stringify(shown)).not.toContain('SQLITE_BUSY');
		expect(log).toHaveBeenCalledWith(`[ref ${shown?.ref}] POST /slots/abc failed:`, cause);
	});

	it('leaves expected and framework errors as they are', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});

		expect(
			await handleError({
				kind: 'app',
				error: { status: 410, message: 'That slot has ended' },
				event
			})
		).toBeUndefined();
		expect(
			await handleError({ kind: 'framework', error: { status: 404, message: 'Not Found' }, event })
		).toBeUndefined();
		expect(log).not.toHaveBeenCalled();
	});
});
