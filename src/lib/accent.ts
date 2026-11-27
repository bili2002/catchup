// The accent colour a person picked for this device (Settings → Colour): the colour of buttons,
// links, focus rings and everything else drawn in the accent. Eight presets, no free choice. Safe
// to import on the server and in the browser.
//
// The choice lives in a cookie, so the server draws the page in it from the first byte. The
// layout puts the preset's six values on its wrapper (`accentStyle`), and `app.css` maps them
// onto `--color-accent`, `--color-accent-soft` and `--color-on-accent` for light and for dark.

/** Holds a preset's id. Set by the `colour` action in Settings, read by the layout's load. */
export const ACCENT_COOKIE = 'accent';
export const ACCENT_COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;

/** `accent` fills buttons and colours links, `soft` is its pale panel, `on` is text on `accent`. */
export type AccentColours = { accent: string; soft: string; on: string };

export type Accent = {
	id: string;
	/** The colour's name, which is what a screen reader calls its swatch. */
	label: string;
	light: AccentColours;
	dark: AccentColours;
};

/**
 * In the order the swatches are shown. `accent.spec.ts` holds every one of them to a contrast of
 * 4.5:1 or more for button text, in light and in dark, and to a distance from the colour of a
 * warning (`--color-danger`). There is no red for that reason, and Pink leans to magenta.
 */
export const ACCENTS = [
	{
		id: 'teal',
		label: 'Teal',
		light: { accent: '#2c6e5c', soft: '#e3efea', on: '#ffffff' },
		dark: { accent: '#74d1b5', soft: '#1d3029', on: '#0b2a21' }
	},
	{
		id: 'blue',
		label: 'Blue',
		light: { accent: '#2a5db0', soft: '#e3ebf8', on: '#ffffff' },
		dark: { accent: '#8ab4f8', soft: '#1c2a40', on: '#0a2147' }
	},
	{
		id: 'indigo',
		label: 'Indigo',
		light: { accent: '#5b4bc4', soft: '#ebe8fa', on: '#ffffff' },
		dark: { accent: '#b3a7f5', soft: '#272340', on: '#1c1447' }
	},
	{
		id: 'purple',
		label: 'Purple',
		light: { accent: '#8a3d91', soft: '#f4e6f5', on: '#ffffff' },
		dark: { accent: '#dba3e0', soft: '#35203a', on: '#3a0f40' }
	},
	{
		id: 'pink',
		label: 'Pink',
		light: { accent: '#b0305c', soft: '#fae5ec', on: '#ffffff' },
		dark: { accent: '#fa85d4', soft: '#3a1c33', on: '#45073a' }
	},
	{
		id: 'orange',
		label: 'Orange',
		light: { accent: '#a8501a', soft: '#f8eadf', on: '#ffffff' },
		dark: { accent: '#f0a878', soft: '#3a2618', on: '#3d1a02' }
	},
	{
		id: 'gold',
		label: 'Gold',
		light: { accent: '#7a6210', soft: '#f5efd8', on: '#ffffff' },
		dark: { accent: '#dcc060', soft: '#322c14', on: '#2e2500' }
	},
	{
		id: 'slate',
		label: 'Slate',
		light: { accent: '#44546a', soft: '#e7ebf0', on: '#ffffff' },
		dark: { accent: '#b4c2d4', soft: '#252b33', on: '#17212e' }
	}
] as const satisfies readonly Accent[];

export type AccentId = (typeof ACCENTS)[number]['id'];

/** The colour the app had before there was a choice. `app.css` starts from the same six values. */
export const DEFAULT_ACCENT: AccentId = 'teal';

/** The preset with that id, or `undefined` for anything else a form or a cookie may hold. */
export function findAccent(value: unknown): (typeof ACCENTS)[number] | undefined {
	return ACCENTS.find((accent) => accent.id === value);
}

/** The preset a cookie names. A missing, empty or unknown value is the default. */
export function accentFromCookie(value: string | undefined): AccentId {
	return findAccent(value)?.id ?? DEFAULT_ACCENT;
}

/**
 * The preset's six colours as custom properties, for the `style` of the layout's wrapper. Built
 * from the table above only: nothing a person sent ends up in it.
 */
export function accentStyle(id: AccentId): string {
	const { light, dark } = findAccent(id) ?? ACCENTS[0];
	return [
		`--accent-light:${light.accent}`,
		`--accent-soft-light:${light.soft}`,
		`--on-accent-light:${light.on}`,
		`--accent-dark:${dark.accent}`,
		`--accent-soft-dark:${dark.soft}`,
		`--on-accent-dark:${dark.on}`
	].join(';');
}
