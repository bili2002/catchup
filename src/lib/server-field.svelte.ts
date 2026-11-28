// A text field a person edits whose value is stored on the server: the name and phone number of
// "About you" on Settings. What it holds is the person's from the first drawing on; the server
// writes it only while the person has left it alone.
//
// Two things bring the stored value: the page's data (refreshed after any form on the page
// answers, or after a sign-in elsewhere) and the answer to the field's own form. Neither may
// write over what is being typed. And the page's data is not a reliable echo of a save: SvelteKit
// 3.4.1's `refreshAll()` can return without having applied anything when another refresh was
// batched with it or took its place, so a page that reads `data` after awaiting it may read the
// row as it was before the save. The answer carries the row as stored; the field takes it from
// there.
//
//   const name = new ServerField(data.profile.displayName, form?.typed?.displayName);
//   $effect.pre(() => {
//     const stored = data.profile.displayName;
//     untrack(() => name.follow(stored));
//   });
//   <input bind:value={name.value} />

import type { ActionResult } from '$app/forms';

export class ServerField {
	/** What the field holds. Bind it (`bind:value={field.value}`). */
	value = $state('');
	/** The stored value the field last took. While it still holds this, it is untouched. */
	#taken: string;
	/** The stored value in the page's data when `follow` was last told it. */
	#seen: string;

	/**
	 * `stored` is the value in the page's data; `typed` what was typed and refused, on a page drawn
	 * without scripts from a refusal (the field then starts as typed, and is not untouched).
	 */
	constructor(stored: string, typed?: string) {
		this.value = typed ?? stored;
		this.#taken = stored;
		this.#seen = stored;
	}

	/**
	 * The page's data holds `stored`. When that changed (since the last call), an untouched field
	 * takes it; a field being edited keeps what is in it. Call it from an effect that depends on
	 * the data only (read `value` with `untrack`), so that typing does not call it.
	 */
	follow(stored: string): void {
		if (stored === this.#seen) return;
		this.#seen = stored;
		if (this.value === this.#taken) this.value = this.#taken = stored;
	}

	/**
	 * The field's form was answered. `sent` is what the post carried for it; `stored` the value the
	 * answer says is stored; `refused` what was sent and refused, if it was. A field that still
	 * holds what was sent takes the refused value (it stays as typed, to be put right) or the stored
	 * one (a number as it was saved, not as it was typed). A field changed since is left as it is.
	 */
	answered(sent: unknown, stored: string, refused?: string): void {
		if (this.value === sent) this.value = refused ?? stored;
		this.#taken = stored;
	}
}

type Texts<K extends string> = Partial<Record<K, string>>;

/** The strings under `keys` in an object read from an action's answer; anything else is left out. */
function texts<K extends string>(value: unknown, keys: readonly K[]): Texts<K> {
	const found: Texts<K> = {};
	if (typeof value !== 'object' || value === null) return found;
	for (const key of keys) {
		const text: unknown = (value as Record<string, unknown>)[key];
		if (typeof text === 'string') found[key] = text;
	}
	return found;
}

/**
 * What an answer to a form of `ServerField`s says about them: the row as stored (`stored`, from
 * `profile`) and the values refused as typed (`refused`, from `typed`, on a refusal only). Both
 * are empty for an answer that is neither a success nor a refusal, or that carries no row.
 */
export function fieldsAnswer<K extends string>(
	result: ActionResult,
	keys: readonly K[]
): { stored: Texts<K>; refused: Texts<K> } {
	if (result.type !== 'success' && result.type !== 'failure') return { stored: {}, refused: {} };
	return {
		stored: texts(result.data?.profile, keys),
		refused: result.type === 'failure' ? texts(result.data?.typed, keys) : {}
	};
}
