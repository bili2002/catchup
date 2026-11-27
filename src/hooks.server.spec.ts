import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSession, SESSION_COOKIE } from '#lib/server/auth/index.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import { handle, handleError } from './hooks.server.ts';

// The hook asks for the app's one connection: give it a database of this file's own.
vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return { getDb: () => db };
});

type Input = Parameters<typeof handleError>[0];

const event = {
	request: new Request('http://localhost/slots/abc', { method: 'POST' }),
	url: new URL('http://localhost/slots/abc'),
	route: { id: '/slots/[id]' }
} as Input['event'];

type HandleInput = Parameters<typeof handle>[0];

/** Runs the hook for a GET of a page (the public `/welcome`), which answers `response`. */
async function visit(response: Response, sessionToken?: string): Promise<Response> {
	const cookies = {
		get: (name: string) => (name === SESSION_COOKIE ? sessionToken : undefined),
		set: () => {},
		delete: () => {}
	};
	const visited = {
		cookies,
		locals: {},
		route: { id: '/welcome' },
		request: new Request('http://localhost/welcome'),
		url: new URL('http://localhost/welcome')
	} as unknown as HandleInput['event'];
	return handle({ event: visited, resolve: () => Promise.resolve(response) });
}

function html(headers: Record<string, string> = {}): Response {
	return new Response('<!doctype html>', { headers: { 'content-type': 'text/html', ...headers } });
}

describe('handle: caching of signed-in pages', () => {
	function signedIn(): string {
		const ana = insertUser(getDb(), { displayName: 'Ana' });
		return createSession(getDb(), ana.id, Date.now());
	}

	it("keeps a signed-in person's page out of shared caches", async () => {
		const response = await visit(html(), signedIn());
		expect(response.headers.get('cache-control')).toBe('private, no-cache');
	});

	it('also when the content type names its character set', async () => {
		const response = await visit(html({ 'content-type': 'text/html; charset=utf-8' }), signedIn());
		expect(response.headers.get('cache-control')).toBe('private, no-cache');
	});

	it('leaves alone a page that chose its own caching', async () => {
		const response = await visit(html({ 'cache-control': 'private, no-store' }), signedIn());
		expect(response.headers.get('cache-control')).toBe('private, no-store');
	});

	it('leaves alone what is not a page', async () => {
		const json = new Response('{}', { headers: { 'content-type': 'application/json' } });
		expect((await visit(json, signedIn())).headers.has('cache-control')).toBe(false);
		const redirect = new Response(null, { status: 303, headers: { location: '/' } });
		expect((await visit(redirect, signedIn())).headers.has('cache-control')).toBe(false);
	});

	it('leaves a signed-out page alone', async () => {
		expect((await visit(html())).headers.has('cache-control')).toBe(false);
		expect((await visit(html(), 'not-a-session')).headers.has('cache-control')).toBe(false);
	});
});

describe('handleError', () => {
	afterEach(() => vi.restoreAllMocks());

	it('logs an unexpected error under a reference and shows only that reference', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const cause = new Error('SQLITE_BUSY: database is locked');

		const shown = await handleError({ kind: 'unknown', error: cause, event });

		expect(shown?.ref).toMatch(/^[0-9A-F]{6}$/);
		expect(shown?.message).toBe(`Something broke on our side (ref ${shown?.ref})`);
		expect(JSON.stringify(shown)).not.toContain('SQLITE_BUSY');
		expect(log).toHaveBeenCalledWith(`[ref ${shown?.ref}] POST /slots/[id] failed:`, cause);
	});

	it('never writes a sign-in code or an invite token to the log', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const code = 'q7Jx2mVb9Lk4TnWc8Rf1Yh6Zs3Dg5Pa0Ue_Io-AbCdE';
		for (const [path, route] of [
			[`/device/${code}`, '/device/[token]'],
			[`/join/${code}`, '/join/[token]']
		]) {
			const failed = {
				request: new Request(`http://localhost${path}?next=/slots/${code}`),
				url: new URL(`http://localhost${path}?next=/slots/${code}`),
				route: { id: route }
			} as Input['event'];

			const shown = await handleError({ kind: 'unknown', error: new Error('busy'), event: failed });

			expect(log).toHaveBeenLastCalledWith(
				`[ref ${shown?.ref}] GET ${route} failed:`,
				expect.any(Error)
			);
		}
		expect(JSON.stringify(log.mock.calls)).not.toContain(code);
	});

	it('logs the address when it matches no route, since there is nothing else to go by', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const lost = {
			request: new Request('http://localhost/no-such-page'),
			url: new URL('http://localhost/no-such-page'),
			route: { id: null }
		} as Input['event'];

		const shown = await handleError({ kind: 'unknown', error: new Error('busy'), event: lost });

		expect(log).toHaveBeenCalledWith(
			`[ref ${shown?.ref}] GET /no-such-page failed:`,
			expect.any(Error)
		);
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
