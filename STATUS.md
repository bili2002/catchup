# Status

## Last session

2026-11-28 — Wave 2 (calendar, group calls, chat, group notifications, accounts, polish) built and
merged into `develop` (#23–#28, #31–#33, #35, #39, #46), each through a local green gate and a
cold review, and deployed in the `catchup` container on the home server. The change notes of both
waves are folded into this file, `CLAUDE.md` and `DECISIONS.md` (#48). Awaiting the owner's
verification on real phones, then promotion to `main`.

## What exists

- **Accounts:** join by a friend's invite link with a name, a username and a password; sign in on
  `/welcome` (or with a typed sign-in code); people who joined before passwords are offered to
  choose theirs from the feed and Settings. Change password in Settings. The owner makes one-time
  reset links on `/settings/people`; a rescue script makes one on the box.
- **Friends** are per-person connections: invite link with Share, "Get a new link", Remove; each
  friend's username under their name.
- **Post a slot** with one-tap presets ("Now · 30 min", "Now · 1 hour", "Tonight") or a day,
  start, length and note; opened for a day from the week, it is the custom row alone. The phone
  number is the only contact detail, and it is optional.
- **Feed** under "Now", "Later today", "Tomorrow", then weekdays; claim, release and cancel, with
  a call hand-off (WhatsApp / phone).
- **Week** (`/week`): seven days on a grid from 08:00 to 23:00, opening at the present hour; tap an
  empty time to post a slot there; day names held at the top while scrolling (browsers with
  scroll-driven animations).
- **Group calls:** the owner or the claimer opens a claimed slot to their mutual friends, who join
  up to six on the call and can leave; once anyone joins, the owner starts the call.
- **Chat** on a catch-up's page for the people on the call, gone at the slot's end; each reads
  from when they came on.
- **Share a slot** into a chat, with a link preview and a join-from-link path.
- **Installable** (Home Screen) with a sign-in hand-off for Apple devices and a typed sign-in code
  as the fallback.
- **Opt-in push** for posted, claimed, released, cancelled, opened, joined, left and chat
  messages, with caps (see "Open decisions"); the notifications screen shows when a push was last
  delivered to the device. The test button is gone.
- **Colour:** eight accent presets in Settings, kept per device.
- One-command deploy with backup and rollback.

## Verify command (read by the orchestrate skill)

- **Dev (tailnet only):** `npm run dev -- --host` → http://100.102.96.122:5173. Forms, share and
  push do not fully work there (plain http).
- **Integrated build:** `./deploy.sh develop` builds `origin/develop` from a fresh clone, backs up
  the database to `~/catchup-backups/`, restarts the `catchup` container on `127.0.0.1:8083` and
  verifies it (`/health` 200; a form post with the public address as `Origin` accepted, another
  `Origin` refused). If `/health` fails it rolls back the image and the database; if an `Origin`
  check fails it stops with the new container left running.
- **Public address:** https://serverche.tail8236e9.ts.net:10000 (Tailscale Funnel on; `/health`
  answered 200 there on 2026-11-28). Form posts are accepted only through this address.
- **First account:** `<public address>/join/<SETUP_TOKEN>`, the token in `~/.config/catchup.env`;
  it works only while nobody has joined. That person is the owner.
- **Locked out:** `docker exec catchup node scripts/reset-link.mjs [<username or id>]` (no
  argument lists everyone). It prints a live reset link: open it or hand it over, never paste it
  into a log, an issue or a doc.
- **Push delivery:** turn notifications on, have a friend claim one of your slots (claims are not
  capped), then look at "Last delivered" on the notifications screen. A refused send is in the
  container log as `[push] <kind>: subscription <id> at <host> failed: <status> <reason>`.
- **Local gate (CI is not running for this repo):**
  `npm run check && npm run lint && npm run test:unit -- --run && npm run build && npm run test:e2e:docker`

## Not verified on real devices

Nobody on the build side has an iPhone or a second phone; the browser tests run desktop Chromium.

- **iPhone:** Add to Home Screen; whether the installed app opens on "Sign in as …" (the manifest
  `start_url` hand-off), on the feed, or needs the typed code; the notification permission prompt,
  delivery, what tapping a notification opens, and whether a replaced notification alerts again.
- **Android:** the installed app's look; push delivery through the phone's browser (its push
  service must be on the allowlist in `src/lib/server/push/subscriptions.ts`; a refusal names the
  host).
- **Link previews** in WhatsApp, iMessage and Telegram.
- **Week:** a sideways swipe or vertical scroll that starts on an empty time opens nothing, a tap
  does (iPhone and Android); a long press on an hour (Chrome's link menu; the iPhone callout is
  off); the paint at 08:00 then jump to the present hour on load; the day names held at the top
  (iOS 26 and later; Safari before 26 leaves them at the top of the grid).
- **Group calls on two phones or more:** open, join, leave, a give-back that hands the call to a
  joiner, and that each notification names who starts the call.
- **Chat on a phone keyboard:** the keyboard stays open after Send, and the field, Send and a
  refusal stay clear of the bottom bar.
- **Accounts:** phones' password managers offering to save and fill the username and password.
- **Tailscale Funnel** forwarded the visitor's address on 2026-11-27. If it ever stops, everyone
  shares one rate-limit bucket; the log line "Could not read the visitor's address" is the sign.

## Open decisions for the owner

- **Push caps** (in memory, a restart forgets them): a poster's first 2 posts in 6 hours ring
  their friends; an opened call invites the friends of both once per slot and claimer, at most 3
  of one owner's calls in 6 hours; the other of the two hears "opened" at most 3 times per slot;
  one person's joining and leaving rings at most 4 times per call; chat rings each person at most
  once a minute per call (one chatty person silences the others' messages). Keep the numbers?
- **An "is free" notification is never withdrawn:** after a claim it stays in other friends' trays
  and opens "Taken". Acceptable?
- **Usernames visible to friends:** a friend can spend a username's sign-in limit (5 wrong tries
  lock it for 10 minutes). Keep?
- **Colour per device or per account:** today a cookie, so on an iPhone it does not carry from
  Safari into the installed app.
- **CI:** GitHub Actions is not running (account billing); the local gate is the merge gate. Fix
  billing or make the repo public to restore it.

## Next steps

1. Owner walks the list above on their own phone, and with a second phone for group calls and chat.
2. One friend with an iPhone tests install, sign-in hand-off and notifications before the link
   goes to everyone.
3. Owner answers the open decisions.
4. Promote `develop` → `main` (`promote-develop`); that step deletes `docs/changes/`, already
   folded here.
5. In flight: #42 (display names without control, invisible or line-breaking characters).
   Recorded and not filed: `autoRefresh` reloads the page when `/health` answers but the data
   request fails (every 5 s on a chat page); the bottom bar's sizes are repeated in three places;
   an `enhanceInPlace` "stay where you are" option to replace `Chat.svelte`'s wrapper;
   `.status.idle` repeated in seven route files; `expectNoPresets` and `slotsOf` duplicated in
   `week.e2e.ts` and `new.e2e.ts`.
6. Next wave from `IDEAS.md`.
