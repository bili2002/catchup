# #58 Short link per username: `/@<username>`

## Status

- New route `src/routes/@[username]/` (SvelteKit 3.4.1 accepts a folder starting with `@`: only
  `+page@…` / `+layout@…` file names give `@` a meaning; checked with a built server). Route id
  `/@[username]`, public to the route guard (`PUBLIC_ROUTES` in `auth/guard.ts`); its action checks
  `locals.user` itself. The CLAUDE.md rule "public to the route guard" should list it.
- The load gives `{ username }` (normalised as `accounts/usernames.ts` does) to everyone and reads
  nothing from the database; text that cannot be a username (same rule as the lookup: length, then
  `isUsernameShaped`) is a 404. Signed out: "Create an account" and "Sign in", both with
  `next=/@<username>`. Signed in: one Add (`?/add`, POST), answered with `sendRequest`'s lines.
- `addFriendAction(meId, typed, extra)` in `src/lib/server/add-friend.ts` is the one Add (status per
  refusal, notification hooks), used by Friends and by the short link. `shortLinkPath(username)` in
  `src/lib/short-link.ts` builds the encoded path.
- Friends offers "Your short link" (a Share, text "Add me on Catchup:") above "Your invite link" to
  people who have a username; nothing for those without.
- Link preview: `og:title` "@<username> on Catchup", the shared image, no description;
  `<meta name="robots" content="noindex">`.

## Decision

- **No oracle.** The page, its data and its headers depend only on the address: the same to the
  byte whether anybody has the username (`short-link.e2e.ts`). Only an Add tells, the same lookup
  as Friends' Add behind the same limit (`friend-lookup:<userId>`).
- **A request, never a friendship.** The short link carries no secret, so it only asks; the invite
  link (unchanged) still connects at once.
- **Accepted risks:**
  1. `/%40<username>` is a 404: SvelteKit decodes paths with `decodeURI`, which keeps `%40`.
     Browsers and chat apps send `@` as it is. A `reroute` hook could map it if it ever matters.
  2. A username ending in `.`, `-` or `_`: chat apps often leave a trailing `.` out of a link, which
     then leads to another username's page. Usernames are not changed here.
  3. The heading is whatever well-shaped text the address holds: whoever makes a link chooses it.
     It shows nothing else, and an Add answers "No one has that username".
