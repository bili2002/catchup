import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	ACCENTS,
	DEFAULT_ACCENT,
	accentFromCookie,
	accentStyle,
	findAccent,
	type AccentColours
} from '#lib/accent.ts';

// Contrast as WCAG 2 defines it: https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio

/** The relative luminance of a colour written "#rrggbb". */
function luminance(hex: string): number {
	if (!/^#[0-9a-f]{6}$/.test(hex)) throw new Error(`not a colour: ${hex}`);
	const [red, green, blue] = [1, 3, 5]
		.map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
		.map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(a: string, b: string): number {
	const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (lighter + 0.05) / (darker + 0.05);
}

/** What the stylesheet itself gives a custom property, in its light rules and in its dark ones. */
const [lightCss, darkCss] = readFileSync(new URL('../app.css', import.meta.url), 'utf8').split(
	'@media (prefers-color-scheme: dark)'
);

function inCss(css: string, property: string): string {
	const value = new RegExp(`--color-${property}: (#[0-9a-f]{6});`).exec(css)?.[1];
	if (!value) throw new Error(`app.css has no colour for --color-${property}`);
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
		colours: preset[scheme] as AccentColours,
		surface: inCss(css, 'surface'),
		background: inCss(css, 'bg'),
		text: inCss(css, 'text')
	}))
);

/** The least contrast text may have (WCAG AA for text of ordinary size). */
const READABLE = 4.5;

describe('the contrast measure', () => {
	it('gives black on white 21 and a colour on itself 1', () => {
		expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
		expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 5);
		expect(contrast('#2c6e5c', '#2c6e5c')).toBe(1);
		// A known pair: this grey is the lightest that passes on white.
		expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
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

	it('have the colour the stylesheet starts from as their default', () => {
		const preset = findAccent(DEFAULT_ACCENT)!;
		for (const { scheme, css } of SCHEMES) {
			expect(preset[scheme], scheme).toEqual({
				accent: inCss(css, 'accent'),
				soft: inCss(css, 'accent-soft'),
				on: inCss(css, 'on-accent')
			});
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
