import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { PushPayload } from '#lib/push/payload.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { pushSubscriptions, type PushSubscription } from '#lib/server/db/schema.ts';
import { fakeSender, insertSubscription, refusal } from '#lib/server/push/fixtures.ts';
import { deliver } from '#lib/server/push/send.ts';

const NOW = Date.UTC(2026, 10, 27, 12, 0);
const OPTIONS = { label: 'test', ttlSeconds: 60 };
const MESSAGE: PushPayload = {
	title: 'Ana is free 18:00–19:00',
	body: 'Tap to claim it.',
	tag: 'slot-abc',
	url: '/slots/abc'
};

describe('deliver', () => {
	let db: Db;
	let row: PushSubscription;
	let log: MockInstance<typeof console.error>;

	beforeEach(() => {
		db = createTestDb();
		row = insertSubscription(db, insertUser(db, { displayName: 'Ana' }), {}, NOW - 1000);
		log = vi.spyOn(console, 'error').mockImplementation(() => {});
	});
	afterEach(() => vi.restoreAllMocks());

	function stored(): PushSubscription | undefined {
		return db.select().from(pushSubscriptions).where(eq(pushSubscriptions.id, row.id)).get();
	}

	it('sends the payload as JSON with the keys, and notes the success on the row', async () => {
		db.update(pushSubscriptions).set({ failureCount: 3 }).run();
		const { sender, sent } = fakeSender();
		const spied = vi.fn(sender);

		const delivery = await deliver(db, spied, row, MESSAGE, { ...OPTIONS, topic: 'abc' }, NOW);

		expect(delivery).toEqual({ ok: true, host: 'fcm.googleapis.com', status: 201 });
		expect(spied).toHaveBeenCalledWith(
			{ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
			JSON.stringify(MESSAGE),
			{ ttlSeconds: 60, topic: 'abc' }
		);
		expect(sent).toHaveLength(1);
		expect(stored()).toMatchObject({ lastSuccessAt: NOW, failureCount: 0 });
		expect(log).not.toHaveBeenCalled();
	});

	it.each([410, 404])('deletes the subscription when the push service says %i', async (status) => {
		const { sender } = fakeSender((endpoint) => refusal(status, 'gone', endpoint));

		const delivery = await deliver(db, sender, row, MESSAGE, OPTIONS, NOW);

		expect(delivery).toEqual({
			ok: false,
			host: 'fcm.googleapis.com',
			status,
			reason: 'gone',
			removed: true
		});
		expect(stored()).toBeUndefined();
		expect(log).toHaveBeenCalledWith(
			`[push] test: subscription ${row.id} at fcm.googleapis.com failed: ${status} gone (subscription removed)`
		);
	});

	it('counts any other refusal and keeps the subscription', async () => {
		const { sender } = fakeSender((endpoint) => refusal(403, '{"reason":"BadJwtToken"}', endpoint));

		expect(await deliver(db, sender, row, MESSAGE, OPTIONS, NOW)).toEqual({
			ok: false,
			host: 'fcm.googleapis.com',
			status: 403,
			reason: 'BadJwtToken',
			removed: false
		});
		await deliver(db, sender, row, MESSAGE, OPTIONS, NOW + 1);

		expect(stored()).toMatchObject({ failureCount: 2, lastSuccessAt: null });
	});

	it('counts a push service that never answered, with the network error as the reason', async () => {
		const unreachable = Object.assign(new Error('getaddrinfo ENOTFOUND fcm.googleapis.com'), {
			code: 'ENOTFOUND'
		});
		const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
		const answers = [unreachable, reset, new Error('Socket timeout')];
		const { sender } = fakeSender(() => answers.shift()!);

		const reasons = [];
		for (let i = 0; i < 3; i++) {
			const delivery = await deliver(db, sender, row, MESSAGE, OPTIONS, NOW);
			expect(delivery).toMatchObject({ ok: false, status: null, removed: false });
			reasons.push(!delivery.ok && delivery.reason);
		}

		expect(reasons).toEqual([
			'getaddrinfo ENOTFOUND fcm.googleapis.com',
			'ECONNRESET socket hang up',
			'Socket timeout'
		]);
		expect(stored()).toMatchObject({ failureCount: 3 });
		expect(log).toHaveBeenLastCalledWith(
			`[push] test: subscription ${row.id} at fcm.googleapis.com failed: no answer Socket timeout`
		);
	});

	it("puts a push service's own words into one short line", async () => {
		const bodies: [string, string][] = [
			[
				'{"error":{"code":403,"message":"Sender mismatch","status":"PERMISSION_DENIED"}}',
				'Sender mismatch'
			],
			['{"code":400,"errno":102,"error":"Bad Request","message":"Bad VAPID"}', 'Bad VAPID'],
			['<html><body>\n<h1>Too  Many</h1>\n<p>Slow down</p></body></html>', 'Too Many Slow down'],
			['', ''],
			['x'.repeat(500), `${'x'.repeat(200)}…`]
		];
		for (const [body, reason] of bodies) {
			const { sender } = fakeSender((endpoint) => refusal(429, body, endpoint));
			const delivery = await deliver(db, sender, row, MESSAGE, OPTIONS, NOW);
			expect(!delivery.ok && delivery.reason).toBe(reason);
		}
	});

	it('never logs or reports the address or the keys, even when the refusal quotes them', async () => {
		const token = row.endpoint.slice(row.endpoint.lastIndexOf('/') + 1);
		const { sender } = fakeSender((endpoint) =>
			refusal(400, `Bad subscription ${endpoint} (token ${token})`, endpoint)
		);

		const delivery = await deliver(db, sender, row, MESSAGE, OPTIONS, NOW);

		const said = JSON.stringify([delivery, log.mock.calls]);
		expect(said).not.toContain(row.endpoint);
		expect(said).not.toContain(token);
		expect(said).not.toContain(row.p256dh);
		expect(said).not.toContain(row.auth);
		expect(said).toContain('Bad subscription [address] (token [token])');
		// The error object, which carries the address, is never handed to the log.
		expect(log.mock.calls.flat().every((part) => typeof part === 'string')).toBe(true);
	});
});
