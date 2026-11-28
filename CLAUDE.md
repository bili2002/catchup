# Catchup — project notes for Claude

A private, mobile-first web page for the owner and their friends to find someone to call. You
post "I'm free 18:00–19:00"; your friends see it in a feed, on a week grid and (if they opted in)
as a push notification; the first friend to claim the slot gets the call. The call itself happens
on WhatsApp / FaceTime / the phone. Most friends are on iPhone, the owner is on Android.

Solo developer; code is authored by Claude workers picking up GitHub issues. Read `STATUS.md`
first for where we are, then `DECISIONS.md` for "why", then `IDEAS.md` for "what's next".

## Key facts

- **Stack:** SvelteKit 3 (3.4.1 installed; Svelte 5 runes, TypeScript) + `adapter-node`; SQLite via
  `better-sqlite3` + Drizzle ORM; `web-push` for notifications. One Node process serves UI, API
  and push. Runs as one Docker container on the owner's home server (`serverche`), public through
  Tailscale Funnel.
- **These versions are newer than most training data** (SvelteKit 3, Vite 8, Vitest 5, TS 6).
  Follow the patterns already in the repo (`src/env.ts` + `$app/env/private`, `#lib/...` imports,
  kit config inside `vite.config.ts`) and check https://svelte.dev/docs/kit before using an API
  from memory. Don't bump dependency versions in a feature PR.
- **Shared deps are pre-installed.** `package-lock.json` is committed on `develop`. If an issue
  truly needs a new dependency, say so in the PR body; otherwise don't touch `package.json`.
- **Friends are per-person connections**, not one shared group. A slot is visible only to its
  owner's friends. Every query that returns slots or people must filter by friendship; a test must
  prove a non-friend can't see or claim. Two deliberate exceptions: `sharePreview`
  (`slots/share.ts`: name and note for a holder of the owner's invite link) and
  `listPeopleForAdmin` (everyone, for the owner only, `users.is_admin` read from the database).
- **Accounts:** people join through an invite link, or sign up on `/join` without one (never the
  owner, nobody's friend, behind the ALTCHA check and limits: `signUp`), with a name, a username
  and a password; `/welcome` signs in. Passwords are scrypt hashes in `passwords`, never on
  `users` or `locals.user`. Sessions are a server-set HttpOnly cookie; session, sign-in-link and
  reset tokens are stored hashed (the invite token as is: its owner shares it again). The owner
  (first person, `is_admin`) makes reset links on `/settings/people`; rescue is
  `scripts/reset-link.mjs`.
- **Group calls and chat:** the owner or the claimer can open a claimed slot to their mutual
  friends, up to six on the call (`slots/group.ts`; only `slots/seats.ts` touches
  `slot_participants`); once anyone joins, the owner starts the call. The people on a call share a
  chat that ends at the slot's end (only `chat/` touches `slot_messages`); each reads from when
  they came on, strictly after.
- **Times are stored as UTC epoch milliseconds** and rendered in the viewer's time zone with
  `Intl.DateTimeFormat`. Never store local time strings.
- **Domain functions take `db` first and `now` (epoch ms) last** when time-dependent. Modules
  under `src/lib/server/<domain>/` never import the connection module or `$app/*`; routes pass
  `getDb()` and `Date.now()` in. This is what makes them testable.
- **Ids and tokens are random strings of at least 128 bits**, never autoincrement (the typed
  8-character sign-in code is the one exception, safe only behind its rate limit).
- **No secrets in the repo.** VAPID keys and anything else secret live in
  `~/.config/catchup.env` on the box. `.env.example` lists the variable names only.
- **No real names, phone numbers or messages** in issues, PRs, tests or docs. Fixtures are
  synthetic.

## Commands

```
npm run dev -- --host                 # dev server on :5173 (tailnet: http://100.102.96.122:5173)
npm run check && npm run lint && npm run test:unit -- --run && npm run build \
  && npm run test:e2e:docker          # the green gate
npm run test:e2e:docker               # Playwright inside the official Docker image. Use this, not
                                      # `npm run test:e2e`: the box lacks the browser's system
                                      # libraries. Extra args pass through to `playwright test`.
npm run db:generate                   # after changing src/lib/server/db/schema.ts
```

`DATABASE_URL` (path of the SQLite file) must be set; copy `.env.example` to `.env` in a fresh
worktree, then `npm ci`.

## Facts verified on these versions (2026-11-26, extended 2026-11-28)

Checked against the installed packages; trust these over memory.

- **Env:** `$app/env/private` exports only names declared in `src/env.ts`. A declared variable with
  no schema that is unset fails `vite build`, `node build` and any Vitest import (`env_invalid`).
  Optional variables are declared with `schema: (v) => v || undefined`.
- **Imports:** `$lib` is gone. Use `#lib/...` **with the file extension**
  (`#lib/server/db/schema.ts`), or `npm run check` fails. `Handle` / `ServerInit` types come from
  `@sveltejs/kit/hooks`.
- **Hooks:** `handle` is skipped for `/_app/*`, `/service-worker.js` and static files; it runs for
  unknown paths with `event.route.id === null`. `redirect()` to an external location (including
  `//host`) throws a 500.
- **Forms:** a page cannot mix a default and named form actions. With `ORIGIN` set, a form POST
  without that exact `Origin` header gets 403 (the check is off in dev); `event.url` uses `ORIGIN`
  including its port, and `PROTOCOL_HEADER` / `HOST_HEADER` are then ignored.
- **Cookies:** defaults are HttpOnly, SameSite=Lax, and Secure except in dev and on
  `http://localhost`. Don't pass `secure` yourself.
- **Service worker:** lives at `src/service-worker/index.ts`, is auto-registered as a module and
  served in dev. `$service-worker` is removed; use `version` from `$app/env`. It has its own
  `tsconfig.json`; `npm run check` type-checks it with a second `tsc`.
- **Refreshing:** `invalidateAll` is deprecated in favour of `refreshAll`. A failed data refresh
  makes SvelteKit do a full page reload (onto the browser's offline page when there is no
  signal), so never refresh on a timer yourself: use `autoRefresh` from `#lib/auto-refresh.ts`.
  `refreshAll()` (and `enhance`'s `update()`) batches calls in one tick and drops overtaken ones,
  so after `await refreshAll()` `data` may still be the old data.
- **Svelte 5 attributes** in one template block are all written again when any changes:
  `value={form?.x}` beside `disabled={sending}` wipes typed text mid-post. `bind:open` writes its
  state over a `<details>` when scripts start; `bind:value` keeps what was typed.
- **JSON endpoints:** SvelteKit's cross-site check covers form content types only, not
  `application/json`. The guard in `src/routes/api/push/request.ts` shows what a JSON route needs
  (session, exact content type, `Origin` equal to `url.origin`, a size limit).
- **`event.getClientAddress()` throws** in production if the proxy omits the address header. Key
  rate limits with `clientAddress(event)` from `#lib/server/client-address.ts`.
- **Database:** Drizzle `migrate()` works on `:memory:`; with better-sqlite3 `.run().changes` is
  synchronous. better-sqlite3 13 ships prebuilt binaries, but `npm ci` still tries to compile it
  unless given `--ignore-scripts` (the Docker image uses that flag). An `immediate` transaction nested in a deferred one that has
  already read is silently a savepoint with no lock, and can throw `SQLITE_BUSY_SNAPSHOT`.
- **Build:** adapter-node bundles everything except `dependencies` (`better-sqlite3`, `web-push`);
  `build/` does not contain `drizzle/`. `web-push` 4 has named ESM exports only.
- The share and clipboard browser APIs need a secure context, which the plain-http tailnet dev
  address is not. So does the sign-up page's ALTCHA widget (`http://localhost` is one).
- **`enhance` ignores `preventDefault`** from another submit listener on the form: work that must
  finish before a post goes in `enhanceInPlace`'s `prepare` hook.

## Rules learnt

Each of these was a review finding at least once.

- **`/join`, `/join/*`, `/device/*`, `/slots/*`, `/reset/*` and `/@[username]` are public to the route guard.**
  Every load and action there checks `locals.user` itself.
- **Never return `locals.user` whole from a load** (it carries the phone number and invite
  token). After an action changes the signed-in person's own row, write the change into
  `locals.user`, or a form post without scripts renders stale data.
- **Load data is part of the privacy surface.** The slot page's responses are compared byte for
  byte across slot states for people who are not on the call (`share.e2e.ts`). Add a field only
  on the views it applies to (`chat` only on the three on-call views), never unconditionally.
- **Tokens are capabilities.** Never print or log a URL or path under `/join/`, `/device/` or
  `/reset/` (`handleError` logs the route id); `scripts/reset-link.mjs` is the one place that
  prints one. Only manifest codes pass `sessionId` to `createDeviceLink`. Switch a browser's
  session only through `signInAs`.
- **No password, hash or reset token** in any log line, error, test snapshot or returned object.
  In `src/lib/server/accounts/` use the query builder only, never raw `sql` holding a value (its
  errors carry the query text).
- **Group rules and `postMessage` run at top level or inside an `immediate` transaction**, never
  in a deferred one (see the database fact). Take `Date.now()` after an action's last `await`:
  who reads which chat line is decided by comparing times.
- **Forms**
  - Work before scripts load: named actions, POST then redirect, `<details>` confirms
    (`ConfirmDetails`), values typed before hydration kept. Scripted posts use `enhanceInPlace`.
  - A query parameter the form needs (`next`, `day`) goes in a hidden field and comes back in the
    refusal: the answer is at the action's address.
  - What a person edits or opens is `$state` and bound (see the Svelte 5 fact above); a
    `<details>` binds nothing (`ConfirmDetails`) or seeds from the server-drawn element.
  - With several forms on a page, read each answer from its own `result` (`ondone`), not `form`;
    seed fields from the action's answer (return the stored row), never from `data` after an
    await (`ServerField`).
  - Never `disabled` while focused: `SubmitButton` (`aria-disabled`, one post at a time). Status
    lines are always rendered; only their text changes.
- **A positioned element inside a card needs `isolation: isolate`** on the card, or it takes
  taps above the sticky bottom bar.
- **Push:** `notify*` return at once and never throw; recipients are chosen through
  `getSlotForViewer` (chat: `listMessages`) at send time; endpoint URLs and keys are never logged
  or returned. Text for a lock screen goes through `lockScreenText` (`src/lib/text.ts`): every
  title and body that carries a name uses `pushName` in `push/messages.ts` ("Someone" when nothing
  visible is left). Names are cleaned at write by `checkName`, and sentences built in code rely on
  that: a name from anywhere else must be cleaned or isolated. Pass any new text through it. Chat
  uses its own tag and topic, never the slot's.
- **Browser tests**
  - One server, one database and one in-memory rate limiter serve every test: never
    browser-test a limit. Wrong sign-ins and sign-ups (`e2e/accounts.ts`), dead invite links
    (`e2e/hydration.ts`) and wrong sign-in codes (`src/routes/settings/install/install.e2e.ts`)
    each have a budget written beside them: count before adding one. A tap that hashes uses
    `tapAndWait`/`HASH_TIMEOUT`.
  - Playwright's `click()` waits for a button with `aria-disabled="true"` to be enabled, so a
    second tap times out: a double tap is `dblclick()`. Under a stopped page clock
    `requestAnimationFrame` never fires: poll instead.
  - The server has real VAPID keys and a real sender: a test person with a subscription row
    never has a friend or a slot, and every subscription is deleted after its test (`e2e/push.ts`).
  - Test forms under a held response (`holdPosts`) and `context.setOffline(true)`; `holdScripts`
    for the page before hydration. When the answer shows the same words, wait for the focus.
  - `getByLabel('Name')` matches "Username", `'Password'` matches "Show password"; "Sign in" and
    the week's "+" have namesakes too: pass `{ exact: true }`.
  - Time: seed "tomorrow" at fixed hours of tomorrow's UTC date, never `now + N hours`; word days
    at assertion time; for timers, stop the page clock before the page loads and advance only
    with `fastForward`; never assert an order between rows with equal start times.
  - Pin a `userAgent` when behaviour depends on the platform (the Docker browser says Linux).
  - Absence checks on page source use long distinctive names, not short ones that can occur in
    a random id or a hashed asset name.
  - `[id]` in a Playwright path filter is a regex class; filter with `slots/`.
- **A worker pushes a work-in-progress commit early and often.** A session restart once lost a
  worker with thirteen uncommitted files.

## Layout

- `src/lib/server/db/` — Drizzle schema, migrations runner, connection.
- `src/lib/server/<domain>/` — pure server logic per domain (`slots`, `friends`, `auth`,
  `accounts`, `users`, `chat`, `push`). Route files stay thin and call these.
- `src/routes/<feature>/` — one folder per screen; `+page.server.ts` for loads and form actions.
- `src/lib/components/` — shared UI pieces. `src/lib/*.ts` — pure helpers (`time`, `presets`,
  `feed-sections`, `week-layout`, `accent`).
- `src/service-worker/` — the PWA service worker (push display). `e2e/` — browser-test helpers.

## Worker contract

### Branching

- **`main`** = tested and deployed for friends. The human promotes `develop` → `main` after
  verifying (`promote-develop` skill). `main` is the default branch, so `Closes #N` fires at
  promotion.
- **`develop`** = integration branch. All worker PRs target `develop`.
- Branch from `develop`, name `issue-<N>-<short-slug>`. Per-issue worktrees live under
  `worktrees/` (gitignored):
  `git worktree add worktrees/issue-<N>-<slug> -b issue-<N>-<slug> origin/develop`.
- PR labels: `in-progress` → `ready-for-review` → `needs-changes`.

### Before opening a PR

- Run the green gate. Never open a PR on a broken tree.
- If you changed architecture, the data model, or anything captured in `STATUS.md` /
  `DECISIONS.md`, write the entry as a NEW file `docs/changes/<issue>-<slug>.md` (sections
  `## Status` / `## Decision`) in the same PR. Don't append to `STATUS.md` / `DECISIONS.md`
  directly: parallel PRs conflict there.
- Link the issue (`Closes #N`). Title = concise imperative summary. Target = `develop`.
- Reviewers post findings with `gh pr comment` only (no `--approve`).

### House rules

- **Conflict triage before parallel dispatch.** Issues that touch the same files run one after
  the other.
- **Stay inside your issue's "Touched files".** `schema.ts`, `src/env.ts`, `.env.example`,
  `hooks.server.ts` and the layout change only where an issue's own text says so. If you need
  something they lack, say so in the PR body.
- Don't push directly to `main` or `develop`. Don't skip hooks or force-push without the human's
  say-so.
- **Minimal text on screen: labels and buttons; a rule is shown only when it is broken.** No
  explanatory sentence unless it prevents a real mistake (the owner's standing rule).
- **An unclaimed slot must never look like rejection.** No "0 responses" counts, no history of
  missed slots, no trace of a catch-up opened that nobody joined; expired slots simply disappear
  for everyone, the owner included.
- **Claiming is race-safe.** One conditional `UPDATE ... WHERE status='open'`; the claimer wins
  only if exactly one row changed. Never read-then-write.
- **Surface errors with their real cause** next to a retry; never a bare "something went wrong".
- **Mobile first.** Design for a 375 px-wide phone; tap targets at least 44 px; works in both
  light and dark mode.

### Tests

- Vitest for everything under `src/lib/server/` (use an in-memory SQLite database with the
  migrations applied) and for pure helpers. Server logic without a test is not done.
- Playwright (`*.e2e.ts`) for one happy path per screen, run with `npm run test:e2e:docker`.
  GitHub Actions is currently not running for this repo (account billing), so the local green
  gate is the merge gate: paste its output into the PR body.
- When tests would be disproportionate (copy tweak, styling), say so in the PR body.
