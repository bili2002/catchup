# 33 — Accounts, screens: join with a username and password, sign in, change, and reset links

## Status

The account rules (#32) now have their screens. Joining asks for a name, a username and a
password; `/welcome` is the sign-in screen; people who joined before passwords are offered to
choose theirs and can go on using the app meanwhile; the owner makes reset links on a People page.
"Add another device", sign-in codes and the install hand-off are unchanged.

- **Join** (`/join/[token]`, invite and setup link): `?/join` takes `name`, `username`,
  `password`, `next`. `joinByInvite` now requires `credentials` and always returns a Promise; the
  synchronous form is gone. A refusal comes back as `{ name, username, next, field, code,
message }` (`field` is `name`, `username`, `password` or `null`), never the password. A taken
  username says "That one is taken. Pick another, or if it's yours, sign in". The first account
  (setup link) is the owner, as before.
- **Sign in** (`/welcome`): `?/signIn` takes `username`, `password`, `next`, goes through
  `verifySignIn` and `signInAs`, and redirects to `safeNext(next)`. The sign-in code form
  (`?/code`) is behind "Have a sign-in code?" and honours `next` too. Somebody who is signed in
  already is redirected from `/welcome` to `safeNext(next)`.
- **`next`:** "Already joined? Sign in" on a join screen leads to `/welcome?next=<the join
address with its own next>`. After signing in, the join load sends a friend of the inviter (and
  the link's owner) on to that `next`; somebody who is not yet a friend gets the existing
  "Connect with «Name»" button first. Signing in never connects anybody by itself.
- **A refused post keeps `next`.** The page that shows a refusal is at the action's address
  (`?/join`, `?/signIn`), which has no `?next=`: both actions return `next` in the refusal and the
  form reads `form?.next ?? data.next`. Before this, a refused join (a name that was too long)
  already lost where its link was going.
- **People without a username:** the feed load has `needsCredentials`; the feed shows one card
  that links to Settings, and Settings starts with the form (`?/credentials`: `username`,
  `password`, through `setCredentials`, which then writes the row into `locals.user`). Nobody is
  blocked.
- **Settings:** the load has `username` and, for the owner only, `people: true`. "Password" shows
  the username read-only and holds "Change password" (`?/password`: `current`, `password`, through
  `changePassword` with `keepSessionId: locals.sessionId`).
- **People** (`/settings/people`, the owner only): everyone's id, name, username and joined date,
  nothing else. `?/reset` (`userId`) answers `{ userId, resetUrl, expiresAt }`: the only place the
  link ever is. It is not printed; a "Copy link" button copies it with the sentence "Choose a new
  Catchup password here. Works once, until «weekday», «time»." A signed-in person who is not the
  owner gets the not-found page from the load and from the action (how far that goes is under
  "Decision"); a signed-out visitor gets the sign-in screen from the route guard.
- **Reset** (`/reset/[token]`, public): the load changes nothing, sets `Cache-Control: no-store`
  and `Referrer-Policy: no-referrer`, and returns `state: 'choose' | 'used' | 'invalid'` with no id
  and no token. `?/set` (`password`, and `username` for somebody who has none) goes through
  `redeemPasswordReset`, then `signInAs`.
- **Friends:** each friend's username under their name.
- **Device link page:** a dead link shows one "Sign in" button to `/welcome`; replacing somebody
  on a browser says "Signing in as «A» signs «B» out of this browser."
- **Shared code:** `PasswordField.svelte` and `UsernameField.svelte` in `src/lib/components/`
  (the input attributes that make phones offer to save and fill the pair, a Show / Hide control
  that exists only once scripts run, no `value` on a password input, ever, and a username field
  that keeps its own text); `SubmitButton.svelte` (a submit button that is `aria-disabled`, never
  `disabled`, while its post is on its way); `#lib/server/form-fields.ts` (`text`,
  `usernameAsTyped`, and `fieldAtFault`: which field a refusal code is about).
- **`enhanceInPlace` sends one post at a time:** a form sent again while its post is on its way
  is cancelled. That is what lets a button stay enabled, and keep focus, meanwhile. The forms that
  were there before still disable their buttons; nothing changes for them.
- **What a person edits is never drawn from `form`.** The name on the join form, the sign-in code
  and whether its part is open, and whether "Change password" is open are held in state and
  bound; a username field keeps its own text. On Settings, the line under the heading is a
  snippet and "About you" reads `form` only through derived values, so the answer to one of the
  page's five forms does not redraw another's fields.
- **Follow-up, not done here:** `.status.idle { position: absolute }` is repeated in eight route
  files and the `summary` reset in three. One global utility class each would replace them; the
  global stylesheet was outside this issue.
- **Tests:** route-level specs for join (the setup link on an empty database), welcome, settings,
  People and reset; browser paths in `join.e2e.ts`, `welcome/sign-in.e2e.ts`, `settings.e2e.ts`
  and `settings/people/people.e2e.ts`. `e2e/accounts.ts` holds the helpers and the budget of
  hashes and wrong passwords per run.

**To correct in `CLAUDE.md`:**

- "Rules learnt in wave 1", forms: on an element a person edits or opens, never write
  `value={…}` or `open={…}` from `form` or `data` in a block that also holds something that
  changes during a submit (`disabled={sending}`, a status line). Svelte writes every attribute of
  that block again when any of them changes: the field goes back to what the page last knew, and
  a `<details>` shuts. Hold it in `$state` and bind it. Measured here: the name on the join form
  went blank while the join was on its way.
- The same rule's "a control is never `disabled` while it has focus": use `SubmitButton.svelte`
  with `enhanceInPlace`.

- Key facts, "No accounts": people join through an invite link and choose a name, a username and
  a password; `/welcome` is the sign-in screen.
- "Rules learnt in wave 1", forms: a scripted or plain form post ends at the action's address, so
  a query parameter the form depends on (`next`) must travel in a hidden field **and come back in
  the refusal**; the load cannot read it again.
- Browser tests: `getByLabel('Name')` also matches "Username", and `getByLabel('Password')` the
  "Show password" control: pass `{ exact: true }`. A button named "Save" must be the only one on
  its page whose name contains "save".
- Browser tests: see `e2e/accounts.ts` for the budget of hashes and wrong passwords.

## Decision

**[2026-11-28] A friend sees your username**
What: The Friends list shows each friend's username under their name, and the sign-in screen
says "Forgot? Ask the friend who invited you for your username or a reset link."
Why: The owner's choice: with no email there is nobody else to ask. The price, already recorded
with the rules (#32): a friend knows a username and can spend its sign-in limit (five wrong tries
lock that username for ten minutes, thirty for a day). A person who is signed in is not affected,
and a reset link is behind neither limit.

**[2026-11-28] No screen says "owner" or "admin"; People shows nobody else anything**
What: The link to People is in Settings only for the one person who may open it, and the words on
every screen are "the friend who invited you". Whether somebody may is read from the database by
`listPeopleForAdmin` and `createPasswordReset`, not taken from the page's data. To a signed-in
person who is not the owner, the page as HTML (a GET, and a plain form POST) is the same
not-found page, byte for byte and header for header, as an address of the same depth that does
not exist. That is all that is the same:

- `/settings/people/__data.json` answers 200 with an error node, where a made-up address answers
  a bare 404;
- a scripted POST is answered with JSON, where a made-up address answers HTML;
- the public client bundle, served to anybody, contains the route and the words "Create a reset
  link".

So that the page exists can be found out by somebody who looks; no data of anybody is given to
anyone but the owner.
Why: To friends the app has no roles. "Ask the friend who invited you" is true along the chain of
invitations even when that friend cannot make the link themselves. Hiding that the address exists
would need the route guard and the build to treat one page differently, for nothing a person
could use.

**[2026-11-28] Labels and placeholders, not hints**
What: The join form has three labels and one example (`maria.p` in the username field). Nothing
says what a username or a password must be like until one breaks a rule; then the rule's own
message appears under that field and focus goes to it.
Why: The owner's "less text on screen". A phone's password generator never breaks the one rule a
password has (eight characters), and the example shows the shape of a username.

**[2026-11-28] Signing in from an invite link does not connect**
What: After "Already joined? Sign in", somebody who is not yet the inviter's friend lands on the
join screen with its one "Connect with «Name»" button; a friend is sent straight on to `next`.
Why: Opening a link connects nobody, signed in or not (a GET changes nothing), and typing a
password is not agreeing to a connection. The button was there already.

**[2026-11-28] The time on a copied reset sentence is in the zone of whoever made the link**
What: "Works once, until Sunday, 14:05." names a weekday, never "tomorrow", and the time as the
owner's browser shows time.
Why: The sentence is read in a chat, possibly a day later and in another zone. A weekday stays
right when read late; the zone is off by the difference between the two people, on a link that
lasts 24 hours.

**[2026-11-28] Accepted as they are**
What: Three behaviours looked at and left.

- "That one is taken" is also said to a reset-link holder who has no username and to a signed-in
  person choosing one in Settings: the same answer joining gives, to people the app already
  knows.
- Without scripts, a second tap on Join while the first is being answered gets "That one is
  taken… if it's yours, sign in" for the account the first tap made. Before, it made a second
  person.
- A signed-out visitor of `/settings/people` is redirected to the sign-in screen by the route
  guard, not shown the 404: the guard runs before the page and treats every signed-in page alike.
  Why: None of them tells anybody anything joining does not, and the third would need the guard to
  know about one page.
