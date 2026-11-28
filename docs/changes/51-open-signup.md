# 51 — Open sign-up: an account without an invite link

## Status

Anyone who has the site's address can create an account on `/join` (name, username, password),
behind a self-hosted bot check (ALTCHA) and two limits. A new account is never the owner and is
nobody's friend: connecting still happens only through invite links and shared slots. Invite
links, the setup link, signing in and reset links are unchanged.

- **The owner must add one line** to `~/.config/catchup.env` (never committed, never pasted):

  ```
  ALTCHA_HMAC_KEY=<output of: openssl rand -base64 48>
  ```

  Without it (or with fewer than 32 characters, which is logged once) **sign-up stays closed**:
  `/join` says "Too many new accounts right now. Try again later." and creates nobody;
  `/join/challenge` answers 503. `deploy.sh` passes the whole file to the container with
  `--env-file`, and its own check accepts the line (a value may hold `=` and `+`), so no code or
  script change is needed: the next deploy picks it up.

- **Entry point:** on `/welcome`, "New here? Ask a friend for their invite link." is now the link
  "Create an account", to `/join` with the sign-in screen's own `next`.
- **`/join`** (route guard: public, added to `PUBLIC_ROUTES` in `auth/guard.ts`; the page checks
  `locals.user`, and somebody signed in is sent on to `next`). The same fields, words and refusals
  as an invite link, through the new `JoinFields.svelte`, used by `/join/[token]` too. Heading
  "Create an account", button "Join", "Already joined? Sign in". One action, `?/signUp`: `name`,
  `username`, `password`, `next`, `altcha`. A refusal is `joinRefusal` (moved to
  `form-fields.ts`): `{ name, username, next, field, code, message }`, never the password. On
  success: `signInAs`, then `redirect(303, safeNext(next))`.
- **Order of the action:** signed in → redirect (never a second account); no key → closed;
  **the bot check** (`checkSignUpProof`) → `signUp`. So a post without a fresh answer counts
  against no limit and is never hashed.
- **`signUp(db, { displayName, tz?, credentials }, clientAddress, now)`** in
  `friends/invites.ts`, in this order: the name, username and password rules (typed text only,
  not counted); refused while nobody exists (the first person comes through the setup link, or a
  sign-up would leave the setup link dead and nobody the owner); the limits, looked at and counted
  with nothing awaited between, for every try that got that far; then whether the username is
  taken; the hash (behind the existing hash gate); one `immediate` transaction.
- **Never the owner, never a friendship:** the private transaction `join` now takes
  `Joining = { kind: 'setup' } | { kind: 'invite'; inviterId } | { kind: 'open' }`. Only
  `joinByInvite(db, null, …)` makes `setup`, the one kind that sets `is_admin`; only `invite` adds
  a friendship; `open` is refused in the transaction when nobody exists. `joinByInvite`'s
  signature is unchanged.
- **Limits** (in memory, like the others): `sign-up:<addressBlock(address)>` 3 an hour, and
  `sign-up-total` 20 in 24 hours, both counting every try that passed the typed rules, so a taken
  username is answered at most that often (no enumeration) and at most that many hashes are made.
  `addressBlock` (`client-address.ts`, for this limit only): IPv4 as it is, IPv4-mapped IPv6 as
  its IPv4, IPv6 as its /64. `UNKNOWN_ADDRESS` is one shared count (fail closed: what it blocks is
  new accounts, not anybody's sign-in). Sign-in's keys are unchanged.
- **The bot check** (`accounts/sign-up-proof.ts`, ALTCHA v2 protocol through `altcha-lib`): the
  page's widget asks `/join/challenge` (public through `/join/`; `no-store`) for a challenge,
  works it out in the browser (SHA-256, a random 5,000–50,000 steps, well under a second in the
  test browser) and the form posts the answer as `altcha`. Challenges are signed with two keys
  made from `ALTCHA_HMAC_KEY` and carry `purpose: 'sign-up'` and a 10-minute expiry; nothing is
  stored until an answer is accepted, which is then kept by nonce until it expires, so each
  answer works once (at most 10,000 held; past that, new answers are refused rather than old ones
  forgotten). Refused: no answer, another shape, the widget's test answer, first-version answers,
  a forged or changed challenge, a wrong answer, an expired or reused one. All in "Couldn't check
  this browser. Try again." A restart forgets used answers: one could be used once more within its
  10 minutes.
- **The widget** (`altcha` package, imported by `/join` only, once scripts run, from the app's
  own bundle): invisible, starts when a field is focused, no logo or footer, no
  "human interaction" data, words set to plain ones should it ever show any. Nothing on the page
  or the server talks to any other host. Its answer is added to the post by `enhanceInPlace`'s
  new optional `prepare(formData)` hook, which waits for a check under way (a tap during it is
  not lost) and starts one that has not run; after any refusal the widget starts again (an
  answer is used up by being checked).
- **Without scripts** nobody signs up: the page shows "Creating an account needs JavaScript."
  (in `<noscript>`), and a post is refused at the bot check with the name and username kept and
  nothing counted. Invite links still need no scripts.
- **A new account** sees the feed's and the week's "no friends yet" card with "Share your invite
  link", Friends' "Nobody here yet", Settings without People, and no slot, person or username
  but its own (the share privacy matrix compares one to an ordinary non-friend, to the byte). The
  owner sees it in Settings → People like anyone.
- **From a shared slot:** `/slots/ID?via=TOKEN` → the sharer's invite screen → "Already joined?
  Sign in" → "Create an account" → back on the invite screen, signed in → "Connect with «Name»" →
  the slot. Signing up connects nobody by itself, exactly like signing in.
- **New dependencies** (devDependencies, bundled by Vite, exact versions, each at least two weeks
  old when installed): `altcha` 3.6.0 (2026-11-12; brings `hash-wasm` 4.13.0, 2026-11-07) and
  `altcha-lib` 2.8.0 (2026-10-24). `npm audit` reports nothing for them.
- **Tests:** `friends/sign-up.spec.ts`, `accounts/sign-up-proof.spec.ts`,
  `accounts/sign-up-proof-store.spec.ts`, `routes/join/sign-up.spec.ts`, `addressBlock` in
  `client-address.spec.ts`, the `prepare` hook in `enhance-in-place.spec.ts`, `/join` in
  `guard.spec.ts`; browser: `routes/join/sign-up.e2e.ts` and the signed-up viewer in
  `slots/[id]/share.e2e.ts`. THE SIGN-UP BUDGET (`e2e/accounts.ts`): a run signs up 2 people of
  the 3 one address may.

## Decision

- **Its own function, not a flag on `joinByInvite`.** The danger is a sign-up becoming the owner;
  with the kind of joining written out, `is_admin` depends on `setup` alone and no argument of
  `signUp` reaches it. The steps after the checks (hash, transaction, a username taken meanwhile)
  are shared (`createAccount`), the rules are the same functions.
- **Refused on an empty database** rather than "allowed, not admin": a bot that signed up before
  the owner opened the setup link would leave Catchup without an owner for good.
- **Limits count tries, not accounts.** Counting only accounts made would let a visitor ask about
  usernames without end; counting every try that reaches the username lookup bounds both the
  answers about who exists and the hashing. Typing mistakes the rules catch from the text alone
  are not counted.
- **ALTCHA, self-hosted, invisible.** Chosen by the owner over a third-party check: nothing leaves
  this server, no cookie or tracking, no new text on screen. What it is worth: a script that only
  posts forms gets nowhere, and every try costs some work; a bot written against ALTCHA solves it
  quickly, so the limits remain the real ceiling. The work is SHA-256 with a signed key
  ("deterministic" mode): checking an answer is two HMACs and making a challenge one hash, so the
  open challenge address costs the server next to nothing.
- **`novalidate` on the sign-up form:** while the widget is working it holds a hidden required
  checkbox, and the browser silently refused a tap on Join over it (no submit at all). The
  reasons for empty fields come from the server instead, under the field, as every other reason.
- **SvelteKit's `enhance` ignores `preventDefault`** from another submit listener, so the
  widget's own "check on submit" would have posted twice, the first time without an answer. The
  answer goes in through `prepare` instead.
- Files outside the issue's list, agreed beforehand: `auth/guard.ts` (+ spec),
  `enhance-in-place.ts` (+ spec), `playwright.config.ts` (a key per run), `src/env.ts`,
  `.env.example`, `routes/join/[token]/*` (`JoinFields`, `joinRefusal`), `shell.e2e.ts` (the
  welcome line it looked for).
