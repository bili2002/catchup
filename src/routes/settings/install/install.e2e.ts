import { expect, test, type BrowserContext } from '@playwright/test';
import { desc, eq } from 'drizzle-orm';
import { createSignInCode } from '#lib/server/auth/sign-in-code.ts';
import { deviceLinks, type User } from '#lib/server/db/schema.ts';
import { hydrated } from '../../../../e2e/hydration.ts';
import { seedDb, seedUser, signIn } from '../../../../e2e/seed.ts';

// THE WRONG-CODE BUDGET. Every browser test in a run talks to one server from one address, and
// that server refuses an address after 5 wrong sign-in codes in 10 minutes. This file types ONE
// (the test named for it). Do not add another, do not browser-test the limit itself (its unit
// test is `sign-in-code.spec.ts`), and do not use `--repeat-each` on that test.

const IPHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const ANDROID =
	'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const A_CODE = /^[A-HJKMNP-Z2-9]{4} [A-HJKMNP-Z2-9]{4}$/;

function newestLink(user: User) {
	return seedDb()
		.select()
		.from(deviceLinks)
		.where(eq(deviceLinks.userId, user.id))
		.orderBy(desc(deviceLinks.createdAt))
		.get();
}

/**
 * Makes every page of the context believe it was opened from the Home Screen. Call before the
 * page loads. Chromium cannot be told to match `(display-mode: standalone)` (its media emulation
 * accepts the feature and ignores it), so this answers the page's script instead: what the
 * stylesheet does with the same media query before scripts run is not covered by these tests.
 */
async function openedFromHomeScreen(context: BrowserContext): Promise<void> {
	await context.addInitScript(() => {
		const real = window.matchMedia.bind(window);
		window.matchMedia = (query: string) =>
			real(query === '(display-mode: standalone)' ? 'all' : query);
	});
}

test('show a sign-in code in the browser, type it where Catchup is signed out, and be signed in', async ({
	page,
	context,
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/settings');
	await hydrated(page);

	await page.getByRole('link', { name: 'How to install' }).click();
	await expect(page).toHaveURL('/settings/install');
	await expect(page.getByRole('heading', { name: 'Install Catchup' })).toBeVisible();
	await page.getByRole('button', { name: 'Show a sign-in code' }).click();

	const shown = page.locator('output');
	await expect(shown).toHaveText(A_CODE);
	await expect(page.getByText(/It works once, until \d\d:\d\d\./)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Show a new code' })).toBeVisible();
	const code = (await shown.textContent())!;
	expect(page.url()).not.toContain(code.replace(' ', ''));
	// Good for 10 minutes, and not one of the codes that are counted per session.
	const link = newestLink(ana)!;
	expect(link.expiresAt - link.createdAt).toBe(10 * 60 * 1000);
	expect(link.sessionId).toBeNull();

	// The app on the Home Screen: its own storage, so nobody is signed in there.
	const app = await browser.newContext();
	const appPage = await app.newPage();
	await appPage.goto('/');
	await expect(appPage).toHaveURL('/welcome');
	await hydrated(appPage);
	// The code is the second way in: behind "Have a sign-in code?", under the sign-in form.
	await expect(appPage.getByRole('textbox', { name: 'Sign-in code' })).toBeHidden();
	await appPage.getByText('Have a sign-in code?').click();
	// Typed as people type: lower case, with the gap it was shown with.
	await appPage.getByRole('textbox', { name: 'Sign-in code' }).fill(code.toLowerCase());
	await appPage.getByRole('button', { name: 'Sign in with code' }).click();

	await expect(appPage).toHaveURL('/');
	await expect(appPage.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
	expect(newestLink(ana)?.usedAt).toEqual(expect.any(Number));
	await app.close();
});

test('a wrong code and a mistyped one each say why, keep what was typed, and sign nobody in', async ({
	page
}) => {
	await page.goto('/welcome');
	await hydrated(page);
	await page.getByText('Have a sign-in code?').click();
	const field = page.getByRole('textbox', { name: 'Sign-in code' });
	const refusal = page.locator('#code-refusal');
	await expect(refusal).toHaveText('');

	// Not a code at all: said at once, and not counted as a try.
	await field.fill('abc');
	await page.getByRole('button', { name: 'Sign in with code' }).click();
	await expect(refusal).toHaveText(
		'A sign-in code is 8 letters and digits. Check it and type it again.'
	);
	await expect(field).toHaveValue('abc');
	await expect(field).toBeFocused();
	await expect(field).toHaveAttribute('aria-invalid', 'true');

	// THE one wrong code of the run (see the top of this file).
	await field.fill('zzzz 9999');
	await page.getByRole('button', { name: 'Sign in with code' }).click();
	await expect(refusal).toHaveText(/^That code didn't work\. .* Get a new one and try again\.$/);
	await expect(field).toHaveValue('zzzz 9999');
	await expect(page).toHaveURL('/welcome');

	await page.goto('/');
	await expect(page).toHaveURL('/welcome');
});

test.describe('on an iPhone', () => {
	test.use({ userAgent: IPHONE });

	test('the guide is three pictures and three lines, ending with the name to tap', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings/install');
		await hydrated(page);

		const steps = page.getByRole('listitem');
		await expect(steps).toHaveCount(3);
		await expect(steps.nth(0)).toHaveText("1. Tap Share in Safari's toolbar.");
		await expect(steps.nth(1)).toHaveText('2. Scroll down, tap Add to Home Screen, then Add.');
		await expect(steps.nth(2)).toHaveText(
			'3. Open Catchup from your Home Screen and tap Sign in as Ana.'
		);
		await expect(steps.locator('svg, img')).toHaveCount(3);
		await expect(page.getByText("You're all set.")).toBeHidden();
		await expect(page.getByRole('button', { name: 'Install Catchup' })).toHaveCount(0);
		// The way in when the app opens signed out is on the same screen.
		await expect(page.getByRole('button', { name: 'Show a sign-in code' })).toBeVisible();
	});
});

test.describe('on Android', () => {
	test.use({ userAgent: ANDROID });

	test('says where the menu item is until the browser offers its prompt, then installs with one button', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		// Arriving from another screen, as people do: the offer comes long before the guide is open.
		await page.goto('/settings');
		await hydrated(page);
		await page.evaluate(() => {
			const offer = new Event('beforeinstallprompt', { cancelable: true });
			let refusals = 1;
			Object.assign(offer, {
				// Refuses the first tap, as a browser may, and opens on the second.
				prompt: () => {
					if (refusals-- > 0) return Promise.reject(new Error('Not now'));
					document.body.dataset.prompted = 'yes';
					return Promise.resolve();
				}
			});
			window.dispatchEvent(offer);
			document.body.dataset.bannerStopped = String(offer.defaultPrevented);
		});
		await page.getByRole('link', { name: 'How to install' }).click();

		await expect(page.getByRole('listitem')).toHaveCount(0);
		await expect(
			page.getByText('Open your browser\'s menu (⋮) and tap "Add to Home screen"')
		).toHaveCount(0);
		// A tap the browser refuses says why, and the button stays for another go.
		await page.getByRole('button', { name: 'Install Catchup' }).click();
		await expect(
			page.getByText("Your browser didn't open its install window (Not now). Tap the button again")
		).toBeVisible();
		await page.getByRole('button', { name: 'Install Catchup' }).click();
		await expect(page.locator('body')).toHaveAttribute('data-prompted', 'yes');
		await expect(page.getByText("Your browser didn't open its install window")).toHaveCount(0);
		await expect(page.locator('body')).toHaveAttribute('data-banner-stopped', 'true');
		// A prompt can be shown once: the line about the menu is back.
		await expect(page.getByRole('button', { name: 'Install Catchup' })).toHaveCount(0);
		await expect(
			page.getByText('Open your browser\'s menu (⋮) and tap "Add to Home screen" or "Install app".')
		).toBeVisible();

		await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
		await expect(page.getByText('Installed. Open Catchup from your Home screen.')).toBeVisible();
	});
});

test('on a desktop browser the guide says where to look', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/settings/install');

	await expect(
		page.getByText('Look for the install icon at the end of the address bar')
	).toBeVisible();
	await expect(page.getByRole('listitem')).toHaveCount(0);
});

test.describe('in Safari on a Mac, or on an iPad that calls itself one', () => {
	test.use({
		userAgent:
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15'
	});

	test('the guide names File → Add to Dock, and the way to the code is a full-size button', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings/install');
		await hydrated(page);

		// No touch screen here, so once the scripts have looked it is a Mac and only a Mac.
		await expect(
			page.getByText('In Safari on a Mac, open the File menu and choose "Add to Dock".')
		).toBeVisible();
		await expect(page.getByText('On an iPad')).toHaveCount(0);
		await expect(page.getByText("can't install pages")).toHaveCount(0);
		const back = page.getByRole('link', { name: 'Back to Settings' });
		expect((await back.boundingBox())?.height).toBeGreaterThanOrEqual(44);
	});
});

test.describe("in Safari on a Mac or an iPad, before the page's scripts can tell which", () => {
	test.use({
		javaScriptEnabled: false,
		userAgent:
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15'
	});

	test('the guide says what to do on either', async ({ page, context }) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings/install');

		await expect(
			page.getByText('In Safari on a Mac, open the File menu and choose "Add to Dock".')
		).toBeVisible();
		await expect(page.getByText('On an iPad, tap Share, then "Add to Home Screen".')).toBeVisible();
	});
});

test.describe('opened from the Home Screen', () => {
	test('coming to the guide from Settings says "You\'re all set"', async ({ page, context }) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await openedFromHomeScreen(context);
		await page.goto('/settings');
		await hydrated(page);

		await page.getByRole('link', { name: 'How to install' }).click();

		await expect(page).toHaveURL('/settings/install');
		await expect(page.getByText("You're all set.")).toBeVisible();
		await expect(page.getByText('Look for the install icon')).toBeHidden();
		await expect(page.getByRole('link', { name: 'Go to the feed' })).toBeVisible();
		// It stays: only a launch at this page is sent on. Had the page wrongly started for the
		// feed when it decided it was installed, this post and its answer would not end here.
		await page.getByRole('button', { name: 'Show a sign-in code' }).click();
		await expect(page.locator('output')).toHaveText(A_CODE);
		await expect(page).toHaveURL('/settings/install');
		await expect(page.getByText("You're all set.")).toBeVisible();
	});

	test('an app that launches at the guide goes to the feed', async ({ page, context }) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await openedFromHomeScreen(context);
		await page.goto('/settings');

		// A window that starts at the guide, as an iPhone app does when the phone ignored the
		// manifest's start address: nothing led to it and it is the window's first page. (A test's
		// own page cannot play this part: it starts at about:blank, which leaves an entry behind.)
		const [app] = await Promise.all([
			context.waitForEvent('page'),
			page.evaluate(() => {
				window.open('/settings/install', '_blank', 'noreferrer');
			})
		]);

		await expect(app).toHaveURL('/');
		await expect(app.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
		// The guide was replaced, not stacked under the feed: "back" must not return to it.
		expect(await app.evaluate(() => history.length)).toBe(1);
	});
});

test('in a browser tab, opening the guide directly shows the guide', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/settings/install');
	await hydrated(page);

	await expect(page.getByRole('heading', { name: 'Install Catchup' })).toBeVisible();
	await expect(page.getByText("You're all set.")).toBeHidden();
	await expect(page).toHaveURL('/settings/install');
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false, userAgent: IPHONE });

	test('the steps are there, a code can be shown, and typing it signs in', async ({
		page,
		context,
		browser
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings/install');

		await expect(page.getByRole('listitem')).toHaveCount(3);
		await page.getByRole('button', { name: 'Show a sign-in code' }).click();
		await expect(page.locator('output')).toHaveText(A_CODE);
		const code = (await page.locator('output').textContent())!;

		const app = await browser.newContext({ javaScriptEnabled: false });
		const appPage = await app.newPage();
		await appPage.goto('/welcome');
		await appPage.getByText('Have a sign-in code?').click();
		await appPage.getByRole('textbox', { name: 'Sign-in code' }).fill(code);
		await appPage.getByRole('button', { name: 'Sign in with code' }).click();
		await expect(appPage).toHaveURL('/');
		await expect(appPage.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
		await app.close();
	});

	test('a mistyped code comes back with its reason, still in the field', async ({ page }) => {
		// Seeded, so the test has a real code to mistype by one character too few.
		const ana = seedUser({ displayName: 'Ana' });
		const { code } = createSignInCode(seedDb(), ana.id, Date.now());
		await page.goto('/welcome');

		await page.getByText('Have a sign-in code?').click();
		await page.getByRole('textbox', { name: 'Sign-in code' }).fill(code.slice(0, 7));
		await page.getByRole('button', { name: 'Sign in with code' }).click();

		// The page comes back with the code's part open, or the reason would be out of sight.
		await expect(page.locator('#code-refusal')).toBeVisible();
		await expect(page.locator('#code-refusal')).toHaveText(
			'A sign-in code is 8 letters and digits. Check it and type it again.'
		);
		await expect(page.getByRole('textbox', { name: 'Sign-in code' })).toHaveValue(code.slice(0, 7));
	});
});
