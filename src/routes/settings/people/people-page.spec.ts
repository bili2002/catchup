import { describe, expect, it } from 'vitest';
import { joinedOn, resetLinkText } from './people-page.ts';

describe('joinedOn', () => {
	it('is the date in the reader’s zone', () => {
		const lateEvening = Date.UTC(2026, 10, 12, 23, 30);

		expect(joinedOn(lateEvening, 'UTC')).toBe('12 Nov 2026');
		expect(joinedOn(lateEvening, 'Europe/Sofia')).toBe('13 Nov 2026');
	});
});

describe('resetLinkText', () => {
	it('says what the link is for and names the weekday and time it stops working, in the given zone', () => {
		// A Sunday, 12:05 UTC.
		const expiresAt = Date.UTC(2026, 10, 29, 12, 5);

		expect(resetLinkText(expiresAt, 'UTC')).toBe(
			'Choose a new Catchup password here. Works once, until Sunday, 12:05.'
		);
		expect(resetLinkText(expiresAt, 'Europe/Sofia')).toBe(
			'Choose a new Catchup password here. Works once, until Sunday, 14:05.'
		);
		expect(resetLinkText(Date.UTC(2026, 10, 29, 23, 30), 'Europe/Sofia')).toBe(
			'Choose a new Catchup password here. Works once, until Monday, 01:30.'
		);
	});
});
