// What routes use. The hashing itself (`hash.ts`, `hash-gate.ts`) is not exported from here:
// nothing outside this folder and `friends/invites.ts` should hold a hash.

export { listPeopleForAdmin, type AdminPerson } from '#lib/server/accounts/admin.ts';
export {
	CHANGE_PASSWORD_TRIES,
	CHANGE_PASSWORD_WINDOW_MS,
	changePassword,
	setCredentials,
	type Credentials,
	type CredentialsErrorCode
} from '#lib/server/accounts/credentials.ts';
export {
	PASSWORD_MAX,
	PASSWORD_MAX_TYPED,
	PASSWORD_MIN,
	type PasswordErrorCode
} from '#lib/server/accounts/password-rules.ts';
export {
	createPasswordReset,
	PASSWORD_RESET_TTL_MS,
	passwordResetUsedBy,
	peekPasswordReset,
	redeemPasswordReset
} from '#lib/server/accounts/resets.ts';
export {
	normaliseUsername,
	USERNAME_MAX,
	USERNAME_MAX_TYPED,
	USERNAME_MIN,
	type UsernameErrorCode
} from '#lib/server/accounts/usernames.ts';
export {
	SIGN_IN_ADDRESS_TRIES,
	SIGN_IN_ADDRESS_WINDOW_MS,
	SIGN_IN_DAILY_TRIES,
	SIGN_IN_DAILY_WINDOW_MS,
	SIGN_IN_TRIES,
	SIGN_IN_WINDOW_MS,
	verifySignIn
} from '#lib/server/accounts/verify-sign-in.ts';
