/**
 * The cost every new password hash is made with: about 0.4 s and 128 MiB each on the home server
 * (see docs/changes/32-accounts-rules.md). A hash stored with other values still verifies, and is
 * replaced the next time its owner signs in.
 *
 * In a file of its own so that the specs of the account rules can swap in a cheaper cost; the
 * hashing spec runs this one.
 */
export const SCRYPT = { N: 2 ** 17, r: 8, p: 1 };
