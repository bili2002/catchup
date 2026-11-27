import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACCENTS, DEFAULT_ACCENT, accentFromCookie, accentStyle, findAccent } from '#lib/accent.ts';

/** The red, green and blue of a colour written "#rrggbb", as linear light from 0 to 1. */
function linearRgb(hex: string): [number, number, number] {
	if (!/^#[0-9a-f]{6}$/.test(hex)) throw new Error(`not a colour: ${hex}`);
	const [red, green, blue] = [1, 3, 5]
		.map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
		.map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
	return [red, green, blue];
}

/** Contrast as WCAG 2 defines it: https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio */
function contrast(a: string, b: string): number {
	const luminance = (hex: string) => {
		const [red, green, blue] = linearRgb(hex);
		return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
	};
	const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (lighter + 0.05) / (darker + 0.05);
}

/** A colour in CIE L*a*b* (D65 white), where equal distances look about equally different. */
function lab(hex: string): [number, number, number] {
	const [red, green, blue] = linearRgb(hex);
	const curve = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
	const x = curve((0.4124564 * red + 0.3575761 * green + 0.1804375 * blue) / 0.95047);
	const y = curve(0.2126729 * red + 0.7151522 * green + 0.072175 * blue);
	const z = curve((0.0193339 * red + 0.119192 * green + 0.9503041 * blue) / 1.08883);
	return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** How different two colours look: the distance between them in L*a*b* (CIE76). */
function distance(a: string, b: string): number {
	const [first, second] = [lab(a), lab(b)];
	return Math.hypot(...first.map((part, at) => part - second[at]));
}

/** The stylesheet, whole, and cut into its light rules and what follows its first dark ones. */
const appCss = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
const [lightCss, darkCss] = appCss.split('@media (prefers-color-scheme: dark)');

/** The colour the stylesheet gives the custom property `--«property»` in `css`. */
function inCss(css: string, property: string): string {
	const value = new RegExp(`--${property}: (#[0-9a-f]{6});`).exec(css)?.[1];
	if (!value) throw new Error(`app.css has no colour for --${property}`);
	return value;
}

const SCHEMES = [
	{ scheme: 'light', css: lightCss },
	{ scheme: 'dark', css: darkCss }
] as const;

/** Every preset in both schemes, with the page colours it is drawn on. */
const CASES = ACCENTS.flatMap((preset) =>
	SCHEMES.map(({ scheme, css }) => ({
		name: `${preset.label}, ${scheme}`,
		colours: preset[scheme],
		surface: inCss(css, 'color-surface'),
		background: inCss(css, 'color-bg'),
		text: inCss(css, 'color-text'),
		danger: inCss(css, 'color-danger')
	}))
);

/** The least contrast text may have (WCAG AA for text of ordinary size). */
const READABLE = 4.5;
/**
 * The least distance an accent keeps from the colour of a warning, so that "Remove" and an error
 * line are not taken for a link. For scale: a pink at 20 was too near, and the two presets
 * nearest each other (Blue and Indigo in the dark) are 17.5 apart.
 */
const APART_FROM_DANGER = 22;

describe('the contrast measure', () => {
	it('gives black on white 21 and a colour on itself 1', () => {
		expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
		expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 5);
		expect(contrast('#2c6e5c', '#2c6e5c')).toBe(1);
		// A known pair: this grey is the lightest that passes on white.
		expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
	});
});

describe('the distance measure', () => {
	it('gives black and white 100, a colour and itself 0, and pure red its known place', () => {
		expect(distance('#000000', '#ffffff')).toBeCloseTo(100, 1);
		expect(distance('#2c6e5c', '#2c6e5c')).toBe(0);
		const [lightness, a, b] = lab('#ff0000');
		expect(lightness).toBeCloseTo(53.24, 1);
		expect(a).toBeCloseTo(80.09, 1);
		expect(b).toBeCloseTo(67.2, 1);
	});
});

describe('the presets', () => {
	it('are eight, each with its own id, name and colours', () => {
		expect(ACCENTS).toHaveLength(8);
		expect(new Set(ACCENTS.map((preset) => preset.id)).size).toBe(8);
		expect(new Set(ACCENTS.map((preset) => preset.label)).size).toBe(8);
		expect(new Set(ACCENTS.map((preset) => preset.light.accent)).size).toBe(8);
		expect(new Set(ACCENTS.map((preset) => preset.dark.accent)).size).toBe(8);
	});

	it('have as their default the six values the stylesheet starts from, which it draws the accent with', () => {
		const preset = findAccent(DEFAULT_ACCENT)!;
		for (const scheme of ['light', 'dark'] as const) {
			expect(preset[scheme], scheme).toEqual({
				accent: inCss(appCss, `accent-${scheme}`),
				soft: inCss(appCss, `accent-soft-${scheme}`),
				on: inCss(appCss, `on-accent-${scheme}`)
			});
		}
		// Those six are where the accent comes from, with or without the layout's own six over them.
		for (const { scheme, css } of SCHEMES) {
			expect(css, scheme).toContain(`--color-accent: var(--accent-${scheme});`);
			expect(css, scheme).toContain(`--color-accent-soft: var(--accent-soft-${scheme});`);
			expect(css, scheme).toContain(`--color-on-accent: var(--on-accent-${scheme});`);
		}
	});

	it.each(CASES)('$name: a button’s text can be read on the button', ({ colours }) => {
		expect(contrast(colours.on, colours.accent)).toBeGreaterThanOrEqual(READABLE);
	});

	it.each(CASES)(
		'$name: a link can be read on a card and on the page',
		({ colours, surface, background }) => {
			expect(contrast(colours.accent, surface)).toBeGreaterThanOrEqual(READABLE);
			expect(contrast(colours.accent, background)).toBeGreaterThanOrEqual(READABLE);
		}
	);

	it.each(CASES)(
		'$name: text and links can be read on the soft panel, which is told from a button',
		({ colours, text }) => {
			expect(contrast(text, colours.soft)).toBeGreaterThanOrEqual(READABLE);
			expect(contrast(colours.accent, colours.soft)).toBeGreaterThanOrEqual(READABLE);
		}
	);

	it.each(CASES)(
		'$name: the accent is not taken for the colour of a warning',
		({ colours, danger }) => {
			expect(distance(colours.accent, danger)).toBeGreaterThanOrEqual(APART_FROM_DANGER);
		}
	);
});

describe('accentFromCookie', () => {
	it('takes the id of a preset', () => {
		for (const preset of ACCENTS) expect(accentFromCookie(preset.id)).toBe(preset.id);
	});

	it.each([undefined, '', 'red', 'Teal', ' teal', '#2a5db0', '__proto__', 'constructor', '0'])(
		'falls back to the default for %o',
		(value) => {
			expect(accentFromCookie(value)).toBe(DEFAULT_ACCENT);
		}
	);
});

describe('accentStyle', () => {
	it('sets the six colours of the preset and nothing else', () => {
		expect(accentStyle('blue')).toBe(
			'--accent-light:#2a5db0;--accent-soft-light:#e3ebf8;--on-accent-light:#ffffff;' +
				'--accent-dark:#8ab4f8;--accent-soft-dark:#1c2a40;--on-accent-dark:#0a2147'
		);
	});

	it('is the default’s for an id that is not a preset’s', () => {
		expect(accentStyle('nonsense' as never)).toBe(accentStyle(DEFAULT_ACCENT));
	});
});
