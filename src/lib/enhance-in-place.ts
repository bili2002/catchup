// For forms posted by the page's scripts (`use:enhance`): a post that never reached its action
// leaves the page as it is and says why, instead of replacing it with the error page.

import type { ActionResult, SubmitFunction } from '$app/forms';

/** What SvelteKit's client calls a failure it knows nothing about, such as a request that failed. */
const NO_CAUSE = 'Internal Error';

export type InPlaceOptions = {
	/**
	 * Told why the last post changed nothing, and `''` when a new post starts. Show the text in a
	 * `role="status"` line that is always in the page, near the button.
	 */
	onfailure: (message: string) => void;
	/** Told `true` when a post starts and `false` when it is over: disable the button meanwhile. */
	onsending?: (sending: boolean) => void;
	/**
	 * What is still the case because the post did not happen, to follow "so": "the call isn't
	 * yours yet". Default "nothing was changed".
	 */
	unchanged?: string;
	/**
	 * Called with the result once it has been applied to the page (not after a failed post), and
	 * with what the post carried.
	 */
	ondone?: (result: ActionResult, sent: FormData) => void;
	/**
	 * How the result is applied, as `enhance`'s `update` takes it: `reset: false` keeps what was
	 * typed after a success, `refreshAll: true` reloads the page's data after a refusal too.
	 * Default `enhance`'s own (the form reset and the data reloaded after a success only).
	 */
	update?: { reset?: boolean; refreshAll?: boolean };
	/**
	 * Work to finish before the post is sent, once it counts as on its way (a second tap is
	 * dropped meanwhile): it may add to the `FormData` sent. It answers `null` to send the post,
	 * or why not, which is then the failure, and nothing is sent. Without it the post is sent at
	 * once, exactly as before it existed.
	 */
	prepare?: (formData: FormData) => Promise<string | null>;
};

/**
 * Why a post did not reach its action, in words for the person who tapped. `error` is the
 * `error` of the action result; `online` is `navigator.onLine`.
 *
 * - offline → "You're offline, so «unchanged». Tap again in a moment."
 * - the request failed or nothing useful came back → "Catchup didn't answer, so «unchanged». …"
 * - the server refused it before the action ran (the origin check, a proxy's 429 or 502) → the
 *   reason it gave, then ", so «unchanged»."
 */
export function undeliveredMessage(
	error: unknown,
	online: boolean,
	unchanged = 'nothing was changed'
): string {
	if (!online) return `You're offline, so ${unchanged}. Tap again in a moment.`;
	const cause =
		typeof error === 'object' &&
		error !== null &&
		'message' in error &&
		typeof error.message === 'string'
			? error.message
			: '';
	if (!cause || cause === NO_CAUSE) {
		return `Catchup didn't answer, so ${unchanged}. Tap again in a moment.`;
	}
	return `${cause}, so ${unchanged}.`;
}

/**
 * A submit function for `use:enhance` that behaves as `enhance` does by itself, except when the
 * post never reached its action: the phone is offline, the request failed, or the server refused
 * it first. `enhance` alone then replaces the page with the error page, whose "Try again" reloads
 * and, offline, lands on the browser's "no connection" page. Here the page stays, `onfailure` is
 * told why, and the button can be tapped again.
 *
 * An error the action itself raised still goes to the error page, with its real cause.
 *
 * One post at a time: a form sent again while its post is on its way is not sent twice. So a
 * button need not be `disabled` meanwhile (see `SubmitButton.svelte`).
 *
 * ```svelte
 * <form method="POST" action="?/claim"
 *   use:enhance={enhanceInPlace({
 *     onfailure: (message) => (failure = message),
 *     onsending: (now) => (sending = now)
 *   })}>
 *   <button disabled={sending}>Claim</button>
 * </form>
 * <p role="status">{failure}</p>
 * ```
 */
export function enhanceInPlace(options: InPlaceOptions): SubmitFunction {
	// A form whose button stays tappable while its post is on its way (`aria-disabled`, which
	// leaves focus where it is, where `disabled` throws it off the button) can be sent a second
	// time: that post is dropped here.
	let underWay = false;
	return ({ cancel, formData }) => {
		if (underWay) {
			cancel();
			return;
		}
		// The page is told first, and only then does the post count as on its way. Were telling it
		// to throw, nothing is sent: a form left "on its way" would drop every post after this one,
		// and a button left `disabled` could not be tapped again.
		try {
			options.onsending?.(true);
			options.onfailure('');
		} catch (thrown) {
			options.onsending?.(false);
			throw thrown;
		}
		underWay = true;
		const answer: ReturnType<SubmitFunction> = async ({ result, update }) => {
			try {
				// `status` is there only on a result the action produced. Without it, no action ran.
				if (result.type === 'error' && result.status === undefined) {
					options.onfailure(undeliveredMessage(result.error, navigator.onLine, options.unchanged));
					return;
				}
				await update(options.update);
				options.ondone?.(result, formData);
			} finally {
				underWay = false;
				options.onsending?.(false);
			}
		};
		if (!options.prepare) return answer;
		const stop = () => {
			underWay = false;
			options.onsending?.(false);
		};
		return options.prepare(formData).then(
			(refusal) => {
				if (refusal === null) return answer;
				cancel();
				stop();
				options.onfailure(refusal);
				return undefined;
			},
			(thrown: unknown) => {
				stop();
				throw thrown;
			}
		);
	};
}
