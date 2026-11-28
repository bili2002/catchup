import { expect, test, type APIRequestContext } from '@playwright/test';
import { FIXTURE_PASSWORD } from '#lib/server/db/fixtures.ts';
import { friendRequests } from '#lib/server/db/schema.ts';
import { areFriends } from '#lib/server/friends/index.ts';
import { listRequests } from '#lib/server/friends/requests.ts';
import { HASH_TIMEOUT, signInWith, uniqueUsername } from '../../../e2e/accounts.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { seedDb, seedUser, signIn } from '../../../e2e/seed.ts';

// A person's short link, `/@<username>`. See THE SIGN-UP BUDGET in e2e/accounts.ts: nobody signs
// up here. "Create an account" is followed to the sign-up page and on to "Sign in" from there.

/** A display name long and odd enough that finding it in a page means it was put there. */
const DISTINCT_NAME = 'Teo Quillfeatherby';

/** The `content` of the tag with this `property` or `name` in `html`, or undefined. */
function meta(html: string, key: string): string | undefined {
	return new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`).exec(html)?.[1];
}

/**
 * Everything `request` is answered at `/@<username>`, for the page and for the data behind it
 * (what the app fetches when it moves between pages): status, headers but the date, and body,
 * with the username written out so that two usernames' answers can be compared to the byte.
 */
async function answersAt(request: APIRequestContext, username: string) {
	const answers = [];
	for (const path of [`/@${username}`, `/@${username}/__data.json`]) {
		const response = await request.get(path, { maxRedirects: 0 });
		const headers = Object.entries(response.headers())
			.filter(([name]) => name !== 'date')
			.sort(([a], [b]) => a.localeCompare(b));
		answers.push({
			status: response.status(),
			headers,
			body: (await response.text()).replaceAll(username, 'NAME')
		});
	}
	return answers;
}

/**
 * The same answers without their `etag`, a hash of the body as sent: it differs between two
 * usernames, which are in the body. For comparing the answers at two different usernames.
 */
function unhashed(answers: Awaited<ReturnType<typeof answersAt>>) {
	return answers.map(({ headers, ...rest }) => ({
		...rest,
		headers: headers.filter(([name]) => name !== 'etag')
	}));
}

test('signed out, the page is the same to the byte whether or not anybody has the username', async ({
	request
}) => {
	// Same length, so that nothing but the existence of an account could tell them apart.
	const taken = uniqueUsername('teo');
	const free = uniqueUsername('teo');

	const before = await answersAt(request, taken);
	expect(before.map((answer) => answer.status)).toEqual([200, 200]);
	seedUser({ displayName: DISTINCT_NAME, username: taken });
	const after = await answersAt(request, taken);

	expect(after).toEqual(before);
	expect(unhashed(await answersAt(request, free))).toEqual(unhashed(before));
	// Typed in capitals, it is the same person's page.
	const html = (await (await request.get(`/@${taken.toUpperCase()}`)).text()).replaceAll(
		taken,
		'NAME'
	);
	expect(html).toBe(before[0].body);

	// The link preview: the username from the address, nothing else, and kept out of search.
	expect(meta(html, 'og:title')).toBe('@NAME on Catchup');
	expect(meta(html, 'og:description')).toBeUndefined();
	expect(meta(html, 'robots')).toBe('noindex');
	expect(html).toContain('<title>@NAME · Catchup</title>');
	expect(html).not.toContain(DISTINCT_NAME);
	expect(html).not.toContain('Quillfeatherby');
});

test('what cannot be a username is not found', async ({ request }) => {
	for (const path of ['/@a', '/@-ana', '/@', '/@ana/more']) {
		expect((await request.get(path)).status(), path).toBe(404);
	}
});

test('signed in, nothing before the tap tells whether anybody has the username', async ({
	browser
}) => {
	const viewer = seedUser({ displayName: 'Mira' });
	const taken = uniqueUsername('niko');
	const free = uniqueUsername('niko');
	seedUser({ displayName: DISTINCT_NAME, username: taken });
	const context = await browser.newContext();
	await signIn(context, viewer);

	const answers = await answersAt(context.request, taken);
	expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
	expect(unhashed(await answersAt(context.request, free))).toEqual(unhashed(answers));
	expect(answers[0].body).not.toContain(DISTINCT_NAME);
	// Opening the page asks nobody anything: only the Add button's post does.
	expect(seedDb().select().from(friendRequests).all()).not.toContainEqual(
		expect.objectContaining({ fromId: viewer.id })
	);
	await context.close();
});

test('signed out: "Create an account" and "Sign in" both come back here, then Add sends a request', async ({
	page
}) => {
	const teo = seedUser({ displayName: 'Teo', username: uniqueUsername('teo') });
	const ana = seedUser({
		displayName: 'Ana',
		username: uniqueUsername('ana'),
		password: FIXTURE_PASSWORD
	});
	const here = `/@${teo.username}`;

	await page.goto(here);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText(`@${teo.username}`);
	await expect(page.getByRole('button', { name: 'Add' })).toHaveCount(0);

	await page.getByRole('link', { name: 'Create an account' }).click();
	await expect(page).toHaveURL(`/join?next=${encodeURIComponent(here)}`);
	await hydrated(page);
	await expect(page.locator('input[name="next"]')).toHaveValue(here);

	// Already has an account after all: from the sign-up page to sign in, still coming back here.
	await page.getByText('Already joined?').getByRole('link', { name: 'Sign in' }).click();
	await expect(page).toHaveURL(`/welcome?next=${encodeURIComponent(here)}`);
	await signInWith(page, ana.username!, FIXTURE_PASSWORD);

	await expect(page).toHaveURL(here, { timeout: HASH_TIMEOUT });
	await hydrated(page);
	await page.getByRole('button', { name: 'Add' }).click();

	await expect(page.getByRole('status').filter({ hasText: 'Request sent' })).toBeVisible();
	expect(listRequests(seedDb(), teo.id).incoming.map((row) => row.fromId)).toEqual([ana.id]);
});

test('signed out, "Sign in" carries the way back', async ({ page }) => {
	const teo = seedUser({ displayName: 'Teo', username: uniqueUsername('teo') });
	await page.goto(`/@${teo.username!.toUpperCase()}`);
	await page.getByRole('link', { name: 'Sign in' }).click();
	await expect(page).toHaveURL(`/welcome?next=${encodeURIComponent(`/@${teo.username}`)}`);
});

test('signed in: Add to somebody who had asked already makes friends', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', username: uniqueUsername('ana') });
	const teo = seedUser({ displayName: 'Teo', username: uniqueUsername('teo') });
	seedDb()
		.insert(friendRequests)
		.values({ fromId: teo.id, toId: ana.id, createdAt: Date.now() })
		.run();
	await signIn(context, ana);

	await page.goto(`/@${teo.username}`);
	await hydrated(page);
	await page.getByRole('button', { name: 'Add' }).click();

	await expect(page.getByRole('status').filter({ hasText: "You're now friends" })).toBeVisible();
	expect(areFriends(seedDb(), ana.id, teo.id)).toBe(true);
});

test.describe('without scripts', () => {
	test.use({ javaScriptEnabled: false });

	test('Add sends a request, and on one’s own page says so', async ({ page, context }) => {
		const ana = seedUser({ displayName: 'Ana', username: uniqueUsername('ana') });
		const teo = seedUser({ displayName: 'Teo', username: uniqueUsername('teo') });
		await signIn(context, ana);

		await page.goto(`/@${teo.username}`);
		await page.getByRole('button', { name: 'Add' }).click();
		await expect(page.getByRole('status').filter({ hasText: 'Request sent' })).toBeVisible();
		expect(listRequests(seedDb(), teo.id).incoming.map((row) => row.fromId)).toEqual([ana.id]);

		await page.goto(`/@${ana.username}`);
		await page.getByRole('button', { name: 'Add' }).click();
		await expect(page.getByRole('status').filter({ hasText: "That's you" })).toBeVisible();
	});
});
