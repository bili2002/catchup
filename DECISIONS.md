# Decisions

Format per entry:
**[YYYY-MM-DD] Decision title**
What: what we decided
Why: the reasoning / constraint that drove it

---

**[2026-11-26] A web page (PWA), not a native app**
What: Mobile-first SvelteKit site that can be added to the Home Screen.
Why: Most friends are on iPhone; the owner wants no App Store step. Every direct competitor found
is native and mostly iOS-only.

**[2026-11-26] Claimable slots are the core mechanic**
What: Post a time window; the first friend to claim it gets the call. One claimer per slot.
Why: The owner's own idea, and the market scan found no product with it: the others are "free
now" toggles or shared calendars. "Me too" backup claimers are deferred.

**[2026-11-26] Per-friend connections, not one shared group**
What: Each person has a personal invite link; opening it makes the two people mutual friends. A
slot is visible only to its owner's friends.
Why: Owner's choice at the scope gate (research had recommended one shared circle as simpler).

**[2026-11-26] Feed first; push is opt-in; share link as the universal channel**
What: The feed is the home screen. Push notifications are opt-in. Every slot has a "share" button
that drops a link into an existing chat (WhatsApp etc.).
Why: iPhone web push only works after Add to Home Screen (about five manual taps), so some friends
will never get push. The share link reaches every phone with no install.

**[2026-11-26] Unclaimed slots vanish quietly**
What: No response counts, no history of unclaimed slots; expired slots disappear for everyone.
Why: The social cost of visibly unanswered availability is the best-supported reason earlier apps
(Free, Down to Lunch) faded.

**[2026-11-26] Day-grouped feed instead of a calendar grid in wave 1**
What: Feed sections Today / Tomorrow / This week. Week-grid calendar deferred.
Why: Owner's choice; with around ten friends a time-sorted feed already works as the calendar.

**[2026-11-26] Stack: SvelteKit + adapter-node, SQLite (better-sqlite3 + Drizzle), web-push**
What: One Node process serves UI, API and push fan-out.
Why: SQLite's single writer makes the claim a one-line conditional UPDATE; `web-push` is the
reference library and needs Node crypto; file-based routes give parallel workers clean separation;
zero cost.

**[2026-11-26] Hosting: Docker on serverche, public through Tailscale Funnel on port 10000**
What: https://serverche.tail8236e9.ts.net:10000 → container on 127.0.0.1:8083.
Why: Owner's choice; free, no new account, same deploy habits as tracker-app and hush. Funnel
allows only ports 443 / 8443 / 10000; 443 serves tracker-server and 8443 is reserved for hush.
Caveat: installed Home Screen apps and push subscriptions are bound to this address. Moving later
means every friend reinstalls.

**[2026-11-26] No accounts: invite link + name + server-set cookie**
What: HttpOnly, Secure, SameSite=Lax cookie with a rolling one-year expiry; only token hashes
stored. A logged-in device can mint a one-time "add device" link.
Why: Lowest friction for non-technical friends. iOS keeps Home Screen app storage separate from
Safari, so the add-device link is also how a friend moves their identity into the installed app.

**[2026-11-26] Browser tests run in Docker; the local green gate is the merge gate**
What: `npm run test:e2e:docker` runs Playwright inside the official Playwright image. The gate is
check + lint + unit + build + that script, run locally by the worker.
Why: The box lacks Chromium's system libraries (installing them needs sudo), and GitHub Actions
refuses to start jobs for this private repo because of an account billing problem. The CI workflow
stays in the repo and works again once billing is fixed or the repo is made public.
