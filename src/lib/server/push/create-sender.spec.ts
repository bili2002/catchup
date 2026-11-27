import { generateRequestDetails, generateVAPIDKeys, type RequestOptions } from 'web-push';
import { describe, expect, it, vi } from 'vitest';
import { subscriptionKeys } from '#lib/server/push/fixtures.ts';
import { createSender } from '#lib/server/push/send.ts';

// The real sender, with only the network taken away: `sendNotification` is replaced by web-push's
// own `generateRequestDetails`, which is the first thing the real one calls. It checks every
// option and builds the request that would be made, so a misspelt option, a topic web-push
// refuses or a lost timeout fails here and not on the first real send.
type Built = ReturnType<typeof generateRequestDetails> & { timeout?: number };
const built: Built[] = [];
const given: (RequestOptions | undefined)[] = [];

vi.mock('web-push', async (original) => {
	const real = await original<typeof import('web-push')>();
	return {
		...real,
		sendNotification: (
			subscription: Parameters<typeof real.sendNotification>[0],
			payload: string,
			options?: RequestOptions
		) => {
			given.push(options);
			// As the real one does: what it cannot build is a rejection, not a throw.
			try {
				built.push(real.generateRequestDetails(subscription, payload, options));
			} catch (error) {
				return Promise.reject(error instanceof Error ? error : new Error(String(error)));
			}
			return Promise.resolve({ statusCode: 201, body: '', headers: {} });
		}
	};
});

const keys = generateVAPIDKeys();
const vapid = { subject: 'https://catchup.example', ...keys };

function to() {
	const { endpoint, p256dh, auth } = subscriptionKeys('web.push.apple.com');
	return { endpoint, keys: { p256dh, auth } };
}

describe('createSender', () => {
	it('builds a request web-push accepts: signed, encrypted, urgent, with the TTL and the topic', async () => {
		const subscription = to();
		const topic = 'q'.repeat(32);

		const answer = await createSender(vapid)(subscription, '{"title":"Catchup test"}', {
			ttlSeconds: 1800,
			topic
		});

		expect(answer.statusCode).toBe(201);
		const request = built.at(-1)!;
		expect(request.endpoint).toBe(subscription.endpoint);
		expect(request.method).toBe('POST');
		expect(request.headers).toMatchObject({
			TTL: 1800,
			Urgency: 'high',
			Topic: topic,
			'Content-Encoding': 'aes128gcm'
		});
		// Signed with this server's key for that push service, and nothing sent in clear.
		expect(request.headers.Authorization).toMatch(
			new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${keys.publicKey}$`)
		);
		expect(request.body?.toString('latin1')).not.toContain('Catchup test');
		// A push service that stops answering is given up on.
		expect(request.timeout).toBe(10_000);
		expect(given.at(-1)).toEqual({
			vapidDetails: vapid,
			TTL: 1800,
			urgency: 'high',
			timeout: 10_000,
			topic
		});
	});

	it('leaves the topic out when there is none', async () => {
		await createSender(vapid)(to(), '{}', { ttlSeconds: 60 });

		expect(built.at(-1)!.headers).not.toHaveProperty('Topic');
		expect(given.at(-1)).not.toHaveProperty('topic');
	});

	it('is told by web-push when an option is wrong', async () => {
		// What this file exists to catch, shown once: a topic that is too long never leaves.
		await expect(
			createSender(vapid)(to(), '{}', { ttlSeconds: 60, topic: 'q'.repeat(33) })
		).rejects.toThrow(/maximum of 32 characters/);
	});
});
