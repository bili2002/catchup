// The words for who sees a slot. Safe on the server and in the browser.

/** Who among the poster's friends a slot is for (`SLOT_AUDIENCES` in the schema). */
export type AudienceMode = 'all' | 'only' | 'except';

/**
 * The post screen's line for the choice so far: "All friends", "Only 2 friends", "All except 1".
 * `count` is how many friends are ticked. With none ticked yet, the choice reads as its option
 * does ("Only…", "All except…").
 */
export function audienceSummary(mode: AudienceMode, count: number): string {
	if (mode === 'all') return 'All friends';
	if (mode === 'only') {
		if (count === 0) return 'Only…';
		return `Only ${count} ${count === 1 ? 'friend' : 'friends'}`;
	}
	return count === 0 ? 'All except…' : `All except ${count}`;
}

/**
 * The owner's line on their own slot's page: "Only Ana, Bob" or "Not Mira", or `''` for a slot
 * every friend sees. `names` are the people named who are still the owner's friends: an `only`
 * slot with none left is for its owner alone ("Only you"); an `except` slot with none left is for
 * every friend, and says nothing.
 */
export function audienceLine(mode: AudienceMode, names: readonly string[]): string {
	if (mode === 'only') return names.length === 0 ? 'Only you' : `Only ${names.join(', ')}`;
	if (mode === 'except' && names.length > 0) return `Not ${names.join(', ')}`;
	return '';
}
