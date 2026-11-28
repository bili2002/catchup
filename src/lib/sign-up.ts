// Words and names the sign-up page shares with the server that checks it.

/** The form field the bot check's answer is posted in (the widget's `name`). */
export const PROOF_FIELD = 'altcha';

/** Why a sign-up was refused at the bot check: no answer, or one that is not good (any more). */
export const PROOF_REFUSAL = "Couldn't check this browser. Try again.";

/** Why a sign-up was refused at a limit, or while sign-up is closed. */
export const SIGN_UP_LIMIT_MESSAGE = 'Too many new accounts right now. Try again later.';
