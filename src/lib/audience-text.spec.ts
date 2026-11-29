import { describe, expect, it } from 'vitest';
import { audienceLine, audienceSummary } from '#lib/audience-text.ts';

describe('audienceSummary', () => {
	it('says the choice in a few words', () => {
		expect(audienceSummary('all', 0)).toBe('All friends');
		expect(audienceSummary('all', 3)).toBe('All friends');
		expect(audienceSummary('only', 1)).toBe('Only 1 friend');
		expect(audienceSummary('only', 2)).toBe('Only 2 friends');
		expect(audienceSummary('except', 1)).toBe('All except 1');
		expect(audienceSummary('except', 4)).toBe('All except 4');
	});

	it('reads as the option while nobody is ticked', () => {
		expect(audienceSummary('only', 0)).toBe('Only…');
		expect(audienceSummary('except', 0)).toBe('All except…');
	});
});

describe('audienceLine', () => {
	it('names whom the slot is only for, or kept from', () => {
		expect(audienceLine('only', ['Ana', 'Bob'])).toBe('Only Ana, Bob');
		expect(audienceLine('except', ['Mira'])).toBe('Not Mira');
	});

	it('says nothing for a slot every friend sees', () => {
		expect(audienceLine('all', [])).toBe('');
		expect(audienceLine('except', [])).toBe('');
	});

	it('is "Only you" when nobody named is a friend any more', () => {
		expect(audienceLine('only', [])).toBe('Only you');
	});
});
