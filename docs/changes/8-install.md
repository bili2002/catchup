# 8 — Installable app: manifest, icons, and staying signed in after Add to Home Screen

## Status

Catchup can be put on a Home Screen and opens there as the same person:

- **`/manifest.webmanifest`** is a server route: name "Catchup", fixed `id: "/"`, `scope: "/"`,
  `display: "standalone"`, three icons from `static/icons/` (192, 512, maskable 512). It answers
  `cache-control: private, no-store` and reads no cookies. `src/app.html` has the Apple touch icon
  and light and dark theme colours; the tab icon is the app icon.
- **Identity hand-off.** On an iPhone or iPad (and in Safari on a Mac, which an iPad passes for), a
  signed-in page's manifest link is `/manifest.webmanifest?c=<code>`, and that manifest's
  `start_url` is `/device/<code>`: the installed app's first launch shows "Sign in as «Name»", and
  one tap signs it in. With no `c`, or one that no longer works, `start_url` is `/`. Rules in
  `src/lib/server/auth/manifest-code.ts`; which browsers get a code is `needsManifestCode` in
  `src/lib/platform.ts`.
- **Typed code.** `/settings/install` has "Show a sign-in code": 8 characters, good once and for
  10 minutes; showing a new one stops the person's earlier unused ones working. `/welcome` has a
  "Have a sign-in code?" field (action `?/code`) that redeems it. Five wrong tries from one
  address in 10 minutes and every try from it is refused, right or wrong
  (`src/lib/server/auth/sign-in-code.ts`).
- **Install guide** at `/settings/install`, linked from a new card on `/settings`: three pictured
  steps on an iPhone or iPad; on Android and desktop the browser's own install prompt as a button
  when it has offered one, else one line saying where the menu item is (File → Add to Dock for
  Safari on a Mac); "You're all set" when the page is already running installed.
- **A sign-in link opened by the person already signed in** goes straight to the feed and stays
  unused. The screen for a link that no longer works, which only a signed-out browser sees, now
  leads with what to do ("You're not signed in on this device", a button to `/welcome` for typing
  a code) and gives the reason last: an installed app whose person signed out lands there on
  every launch.
- **Signing out** deletes the unused sign-in links that session made, and a link whose session is
  revoked is dead even if its row is still there.
- **One place signs a browser in** after a link or a code: `signInAs` in
  `src/lib/server/auth/sign-in.ts` (the same person keeps their session; anybody else's is revoked).
- **Signed-in pages** are served with `cache-control: private, no-cache`.
- **The error log** names the route (`/device/[token]`), not the address, so no code or invite
  token is written to it.
- The layout's and the feed's links all go through `resolve()`.

Not verified, because nobody building this has an iPhone: whether iOS starts the installed app at
the manifest's `start_url`, and whether it copies Safari's cookies into it. Each of the three
outcomes ends signed in: the "Sign in as" screen, the feed at once, or the code field on
`/welcome`. Not verified either: the full-screen launch, name and icon on Android (for the owner
to check on their phone).

## Decision

**[2026-11-27] The installed app gets its person through a one-time code in the manifest's address**
What: A manifest code is an ordinary device link (256-bit token, single use, 7 days) that
remembers the session that made it. The token itself is kept in an HttpOnly cookie
(`catchup_install`), because the database has only its hash. It is given again on every page view
while it has 3 days or more left, then replaced; the old one stays good until its own end, so an
icon added from an older page still works. A used code is replaced on the next page view. A
session never has more than 3 unused codes.
Why: Browsers fetch a manifest without cookies, and on an iPhone the Home Screen copy starts with
empty storage, so the address is the only thing that can carry who it is. Replacing at 3 days
left, not daily, keeps a session at two live codes while a page always carries one with at least
3 days to run.

**[2026-11-27] Only browsers whose installed app starts signed out get the code**
What: The layout puts `?c=` on the manifest link only when the User-Agent says iPhone, iPad or
iPod, or says Macintosh without `Chrome/`, `Edg/` or `Firefox/`. That last case is Safari on a
Mac, and it is there because an iPad in desktop mode (its default) sends the very same string;
Chrome, Edge and Firefox on an iPad in desktop mode call themselves `CriOS/`, `EdgiOS/` and
`FxiOS/`, so they qualify too. Everyone else, Chrome, Edge and Firefox on a real Mac included,
gets the plain manifest, `start_url: "/"`.
Why: On Android and in desktop Chrome, Edge and Firefox the installed app shares the browser's
cookies, so it opens signed in and a code would do nothing. Nor would it ever be used up there
(the app's own person opening it is sent to the feed), so it would sit live in the app's start
address for its whole 7 days, be replaced, and sit again. And a `start_url` that changes is not
free: Chrome compares the manifest with the installed app and rewrites the app when it differs;
on Android that sends the new `start_url`, a live sign-in code, to Google's packaging service,
and on a desktop with Chrome Sync the start address may be synced. (From Chrome's documented
behaviour; not measured here.)

**[2026-11-27] What limits a manifest code, since it can sign somebody in**
What: It appears only in the signed-in person's own page (the manifest link and the page data
behind it). It is never in a page address in the browser, so not in the browser's history, a
share sheet or a `Referer` sent anywhere. In the installed app it is the launch address: the app
opens `/device/<code>` on every launch, so there it is in that app's own history and in the
`Referer` of its requests to this site. The error log names routes, not addresses, so a failure
on that page does not write the code down. The manifest's icons are on this site, so the manifest
address as referrer goes nowhere else. The manifest echoes a code only if it is a live manifest
code of the right shape: a typed 8-character code is never looked up there, so the manifest
cannot confirm guesses. No GET uses a code up. Signing out (any `revokeSession`) deletes the
session's unused codes; a code whose session is revoked is dead even if its row survived; a
revoked session is given no new one; and the cookie is cleared on the next signed-out page view.
Pages that carry a code are `private, no-cache`.
Why: A device link is the whole account. What is left, knowingly:

- a script injected into a page could read the code from it;
- a saved copy of a signed-in page's source (a web archive, "Save page as") on an iPhone, iPad or
  in Safari on a Mac contains the live code;
- the iPhone's "Add to Home Screen" sheet may show the start address for a moment;
- what marks a link as a manifest code is only that a session made it (`session_id` is set):
  nothing else may pass `sessionId` to `createDeviceLink` until the table has a column for the
  kind of link. A typed code is likewise known only by having no session and lasting exactly 10
  minutes.

**[2026-11-27] The typed code is the way in wherever a link cannot be opened**
What: A Home Screen app has no address bar, so `/welcome` (where a signed-out app lands) takes an
8-character code. Only wrong tries are counted, and once an address has had 5 in 10 minutes even a
right code is refused, without the database being asked. Typed codes are accepted on `/welcome`
only; `/device/<8 characters>` and the manifest treat them as dead.
Why: A code is about 40 bits. A limit that still let a right code through would only hide the
answers from a guesser, not stop the guessing. `rate-limit.ts` gained `spent()` (looks, counts
nothing) for this.
Left, knowingly: the limit is per address. If the proxy sends no `X-Forwarded-For`, everyone
shares one bucket (`client-address.ts`), and then five wrong typed codes from anyone lock the
typed-code path for everybody for ten minutes; people behind one router share a bucket too.

**[2026-11-27] An app launched at the install guide goes to the feed**
What: `/settings/install`, when running installed and it is the window's first page with no
referrer, replaces itself with `/`. Reaching it from Settings shows "You're all set".
Why: If an iPhone ignores `start_url`, it opens the app at the page that was on screen when it was
added, which is usually the guide.
