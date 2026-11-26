import { describe, expect, it } from 'vitest';
import {
	notifySlotCancelled,
	notifySlotClaimed,
	notifySlotPosted,
	notifySlotReleased
} from '#lib/server/notify.ts';

describe('notify stubs', () => {
	it('return nothing at once, even for a slot that does not exist', () => {
		expect(notifySlotPosted('missing')).toBeUndefined();
		expect(notifySlotClaimed('missing')).toBeUndefined();
		expect(notifySlotReleased('missing', 'nobody')).toBeUndefined();
		expect(notifySlotCancelled('missing', null)).toBeUndefined();
	});
});
