import { expect, test, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { slotAudience, slots, type Slot, type User } from '#lib/server/db/schema.ts';
import { dayOptions } from '#lib/presets.ts';
import { zonedTimeToUtc } from '#lib/time.ts';
import { holdPosts, uniqueUsername } from '../../../e2e/accounts.ts';
import { holdScripts, hydrated } from '../../../e2e/hydration.ts';
import { befriend, seedDb, seedUser, signIn } from '../../../e2e/seed.ts';

// Who sees a slot, on the post screen: one closed line above the presets, which goes with a
// preset tap and with the custom row alike. Whom each path then shows the slot to is held by
// `slots/audience-surface.spec.ts` and the matrices in `slots/[id]/share.e2e.ts`.

const SOFIA = 'Europe/Sofia';
test.use({ timezoneId: SOFIA });

const NOW_30 = /^Now · 30 min \(\d\d:\d\d–\d\d:\d\d\)$/;
const SLOT_PAGE_POSTED = /\/slots\/[\w-]+\?posted=1$/;

/** Ana and three friends; Bob has a username. */
function anaAndFriends() {
	const ana = seedUser({ displayName: 'Ana', tz: SOFIA });
	const bob = seedUser({ displayName: 'Bob', username: uniqueUsername('bob') });
	const mira = seedUser({ displayName: 'Mira' });
	const teo = seedUser({ displayName: 'Teo' });
	for (const friend of [bob, mira, teo]) befriend(ana, friend);
	return { ana, bob, mira, teo };
}

function slotsOf(user: User): Slot[] {
	return seedDb().select().from(slots).where(eq(slots.ownerId, user.id)).all();
}

function namedOn(slot: Slot): string[] {
	return seedDb()
		.select({ userId: slotAudience.userId })
		.from(slotAudience)
		.where(eq(slotAudience.slotId, slot.id))
		.all()
		.map((row) => row.userId)
		.sort();
}

function parts(page: Page) {
	const control = page.locator('details#audience');
	return {
		control,
		summary: control.locator('summary'),
		all: page.getByRole('radio', { name: 'All friends' }),
		only: page.getByRole('radio', { name: 'Only…' }),
		except: page.getByRole('radio', { name: 'All except…' }),
		friend: (name: string) => page.getByRole('checkbox', { name: new RegExp(`^${name}\\b`) }),
		post: page.getByRole('button', { name: 'Post', exact: true }),
		note: page.getByLabel('Note')
	};
}

test('the choice is one closed line; "Only" two friends goes with a preset, and the owner reads whom it is for', async ({
	page,
	context
}) => {
	const { ana, bob, mira } = anaAndFriends();
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);
	const { control, summary, all, only, friend } = parts(page);

	await expect(summary).toHaveText('All friends');
	await expect(control).not.toHaveAttribute('open');
	// Above the presets: it is about them too.
	const [controlBox, presetBox] = await Promise.all([
		summary.boundingBox(),
		page.getByRole('button', { name: NOW_30 }).boundingBox()
	]);
	expect(controlBox!.y).toBeLessThan(presetBox!.y);

	await summary.click();
	await expect(all).toBeChecked();
	// Nobody to pick for "All friends".
	await expect(friend('Bob')).toBeHidden();
	await only.check();
	await expect(friend('Bob')).toBeVisible();
	await expect(summary).toHaveText('Only…');
	// The username, muted, beside the name.
	await expect(friend('Bob')).toHaveAccessibleName(new RegExp(`^Bob ${bob.username}$`));
	await friend('Bob').check();
	await expect(summary).toHaveText('Only 1 friend');
	await friend('Mira').check();
	await expect(summary).toHaveText('Only 2 friends');

	await page.getByRole('button', { name: NOW_30 }).click();

	await expect(page).toHaveURL(SLOT_PAGE_POSTED);
	const [slot] = slotsOf(ana);
	expect(slot.audience).toBe('only');
	expect(namedOn(slot)).toEqual([bob.id, mira.id].sort());
	await expect(page.getByText('Only Bob, Mira', { exact: true })).toBeVisible();
	await expect(page.getByText('Open to your friends')).toHaveCount(0);
	// A slot for some friends is not shared into a chat.
	await expect(page.getByRole('button', { name: 'Share' })).toHaveCount(0);
});

test('a choice that leaves nobody is refused beside it, open, with focus there, and nothing typed is lost', async ({
	page,
	context
}) => {
	const { ana, bob } = anaAndFriends();
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);
	const { control, summary, only, except, friend, post, note } = parts(page);

	await summary.click();
	await only.check();
	await note.fill('tea in hand');
	// Under a held answer the part stays open and the choice stays (nothing follows `form`).
	const release = await holdPosts(page, '?/custom');
	await post.click();
	await expect(control).toHaveAttribute('open');
	await expect(only).toBeChecked();
	release();

	await expect(page.getByRole('alert')).toHaveText('Pick at least one friend');
	await expect(control).toHaveAttribute('open');
	await expect(friend('Bob')).toBeFocused();
	await expect(friend('Bob')).toHaveAttribute('aria-invalid', 'true');
	await expect(only).toBeChecked();
	await expect(note).toHaveValue('tea in hand');
	expect(slotsOf(ana)).toHaveLength(0);

	// Everybody but nobody, with a preset.
	await except.check();
	for (const name of ['Bob', 'Mira', 'Teo']) await friend(name).check();
	await expect(summary).toHaveText('All except 3');
	await page.getByRole('button', { name: NOW_30 }).click();
	await expect(page.getByRole('alert')).toHaveText('Pick at least one friend to show it to');
	expect(slotsOf(ana)).toHaveLength(0);

	await friend('Mira').uncheck();
	await friend('Teo').uncheck();
	await page.getByRole('button', { name: NOW_30 }).click();
	await expect(page).toHaveURL(SLOT_PAGE_POSTED);
	const [slot] = slotsOf(ana);
	expect(slot.audience).toBe('except');
	expect(namedOn(slot)).toEqual([bob.id]);
	await expect(page.getByText('Not Bob', { exact: true })).toBeVisible();
});

test('the Go key in the note posts the custom row, not a preset; with no signal it says so under the row', async ({
	page,
	context
}) => {
	const { ana } = anaAndFriends();
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);
	const { note } = parts(page);
	const start = await page.getByLabel('Start').inputValue();

	await note.fill('walking the dog');
	await context.setOffline(true);
	await note.press('Enter');
	const offline = "You're offline, so nothing was posted. Tap again in a moment.";
	// Said once, under the custom row: the presets' line stays empty.
	await expect(page.getByRole('status').filter({ hasText: offline })).toHaveCount(1);
	await expect(page.locator('.card').getByRole('status')).toHaveText(offline);
	await expect(note).toBeFocused();
	expect(slotsOf(ana)).toHaveLength(0);

	await context.setOffline(false);
	await note.press('Enter');
	await expect(page).toHaveURL(SLOT_PAGE_POSTED);
	const [slot] = slotsOf(ana);
	expect(slot.note).toBe('walking the dog');
	// The custom row's hour long, from its start, not "Now · 30 min".
	expect(slot.endsAt - slot.startsAt).toBe(60 * 60 * 1000);
	expect(
		new Intl.DateTimeFormat('en-GB', {
			timeZone: SOFIA,
			hour: '2-digit',
			minute: '2-digit'
		}).format(slot.startsAt)
	).toBe(start);
});

test('a Go key pressed while a preset is on its way is dropped, and moves neither the answer nor focus', async ({
	page,
	context
}) => {
	const { ana } = anaAndFriends();
	await signIn(context, ana);
	await page.goto('/new');
	await hydrated(page);
	// The preset's post is held, then never arrives.
	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route(
		(url) => url.search.startsWith('?/preset'),
		async (route) => {
			await held;
			await route.abort('internetdisconnected');
		}
	);
	const preset = page.getByRole('button', { name: NOW_30 });
	await preset.click();
	// The Go key, as the browser sends it: the form with no button.
	await page.evaluate(() => document.querySelector<HTMLFormElement>('form#post')!.requestSubmit());
	release();

	// Said under the presets, where the tap was, and focus is back on the preset.
	await expect(page.locator('.presets [role="status"]')).not.toHaveText('');
	await expect(page.locator('.card [role="status"]')).toHaveText('');
	await expect(preset).toBeFocused();
	expect(slotsOf(ana)).toHaveLength(0);
});

test('opened for a day and a start from the week, the audience goes with the post', async ({
	page,
	context
}) => {
	const { ana, mira } = anaAndFriends();
	const day = dayOptions(Date.now(), SOFIA)[2].value;
	const [year, month, date] = day.split('-').map(Number);
	await signIn(context, ana);
	await page.goto(`/new?day=${day}&start=18:30`);
	await hydrated(page);
	const { summary, except, friend, post } = parts(page);
	await expect(page.getByRole('button', { name: NOW_30 })).toHaveCount(0);

	await summary.click();
	await except.check();
	await friend('Mira').check();
	await post.click();

	await expect(page).toHaveURL(SLOT_PAGE_POSTED);
	const [slot] = slotsOf(ana);
	expect(slot.startsAt).toBe(
		zonedTimeToUtc({ year, month, day: date, hour: 18, minute: 30 }, SOFIA)
	);
	expect(slot.audience).toBe('except');
	expect(namedOn(slot)).toEqual([mira.id]);
});

test('a choice made before the scripts started is kept when they do', async ({ page, context }) => {
	const { ana } = anaAndFriends();
	await signIn(context, ana);
	const release = await holdScripts(page);
	await page.goto('/new', { waitUntil: 'domcontentloaded' });
	const { control, summary, only, friend } = parts(page);
	await summary.click();
	await only.check();
	await friend('Mira').check();

	release();
	await hydrated(page);

	await expect(control).toHaveAttribute('open');
	await expect(only).toBeChecked();
	await expect(friend('Mira')).toBeChecked();
	await expect(friend('Bob')).not.toBeChecked();
	await expect(summary).toHaveText('Only 1 friend');
});

test('with no friends there is nothing to choose', async ({ page, context }) => {
	const loner = seedUser({ displayName: 'Ana', tz: SOFIA });
	await signIn(context, loner);
	await page.goto('/new');
	await hydrated(page);
	await expect(page.getByRole('button', { name: NOW_30 })).toBeVisible();
	await expect(page.locator('details#audience')).toHaveCount(0);
});

test.describe('without scripts', () => {
	test.use({ javaScriptEnabled: false });

	test('"All except" one friend posts by the custom row, and the Go key posts the row too', async ({
		page,
		context
	}) => {
		const { ana, mira } = anaAndFriends();
		await signIn(context, ana);
		await page.goto('/new');
		const { summary, except, friend, post, note } = parts(page);

		await summary.click();
		// The friends appear with the choice, with no script to show them.
		await expect(friend('Mira')).toBeHidden();
		await except.check();
		await friend('Mira').check();
		await post.click();

		await expect(page).toHaveURL(SLOT_PAGE_POSTED);
		const [first] = slotsOf(ana);
		expect(first.audience).toBe('except');
		expect(namedOn(first)).toEqual([mira.id]);
		await expect(page.getByText('Not Mira', { exact: true })).toBeVisible();

		// Tomorrow, so that it is in the future and clear of the first slot whatever the hour.
		await page.goto('/new');
		await page.getByLabel('Day').selectOption({ index: 1 });
		await page.getByLabel('Start').selectOption('12:00');
		await note.fill('late one');
		await note.press('Enter');
		await expect(page).toHaveURL(SLOT_PAGE_POSTED);
		expect(slotsOf(ana).map((slot) => slot.note)).toContain('late one');
	});

	test('a preset tap posts the choice', async ({ page, context }) => {
		const { ana, bob } = anaAndFriends();
		await signIn(context, ana);
		await page.goto('/new');
		const { summary, only, friend } = parts(page);

		await summary.click();
		await only.check();
		await friend('Bob').check();
		await page.getByRole('button', { name: NOW_30 }).click();

		await expect(page).toHaveURL(SLOT_PAGE_POSTED);
		const [slot] = slotsOf(ana);
		expect(slot.audience).toBe('only');
		expect(namedOn(slot)).toEqual([bob.id]);
		await expect(page.getByText('Only Bob', { exact: true })).toBeVisible();
	});

	test('a refused choice comes back open, as it was posted', async ({ page, context }) => {
		const { ana } = anaAndFriends();
		await signIn(context, ana);
		await page.goto('/new');
		const { control, summary, except, friend } = parts(page);

		await summary.click();
		await except.check();
		for (const name of ['Bob', 'Mira', 'Teo']) await friend(name).check();
		await page.getByRole('button', { name: NOW_30 }).click();

		await expect(page).toHaveURL('/new?/preset');
		await expect(page.locator('#audience-error')).toHaveText(
			'Pick at least one friend to show it to'
		);
		await expect(control).toHaveAttribute('open');
		await expect(summary).toHaveText('All except 3');
		await expect(except).toBeChecked();
		for (const name of ['Bob', 'Mira', 'Teo']) await expect(friend(name)).toBeChecked();
		expect(slotsOf(ana)).toHaveLength(0);
	});
});
