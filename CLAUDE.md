# Catchup — project notes for Claude

A private, mobile-first web page for the owner and their friends to find someone to call. You
post "I'm free 18:00–19:00"; your friends see it in a feed (and as a push notification if they
opted in); the first friend to claim the slot gets the call. The call itself happens on
WhatsApp / FaceTime / the phone. Most friends are on iPhone, the owner is on Android.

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
  prove a non-friend can't see or claim. The one deliberate exception is `sharePreview` in
  `src/lib/server/slots/share.ts` (name and note for a holder of the owner's invite link).
- **No accounts.** People join through an invite link and pick a name; a server-set HttpOnly
  cookie holds the session. Only token hashes are stored.
- **Times are stored as UTC epoch milliseconds** and rendered in the viewer's time zone with
  `Intl.DateTimeFormat`. Never store local time strings.
- **Domain functions take `db` first and `now` (epoch ms) last** when time-dependent. Modules
  under `src/lib/server/<domain>/` never import the connection module or `$app/*`; routes pass
  `getDb()` and `Date.now()` in. This is what makes them testable.
- **Ids and tokens are random strings of at least 128 bits**, never autoincrement.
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

## Facts verified on these versions (2026-11-26)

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
- **JSON endpoints:** SvelteKit's cross-site check covers form content types only, not
  `application/json`. The guard in `src/routes/api/push/request.ts` shows what a JSON route needs
  (session, exact content type, `Origin` equal to `url.origin`, a size limit).
- **`event.getClientAddress()` throws** in production if the proxy omits the address header. Key
  rate limits with `clientAddress(event)` from `#lib/server/client-address.ts`.
- **Database:** Drizzle `migrate()` works on `:memory:`; with better-sqlite3 `.run().changes` is
  synchronous. better-sqlite3 13 ships prebuilt binaries, but `npm ci` still tries to compile it
  unless given `--ignore-scripts` (the Docker image uses that flag; this box works without it
  only because Python is installed).
- **Build:** adapter-node bundles everything except `dependencies` (`better-sqlite3`, `web-push`);
  `build/` does not contain `drizzle/`. `web-push` 4 has named ESM exports only.
- The share and clipboard browser APIs need a secure context, which the plain-http tailnet dev
  address is not.

## Rules learnt in wave 1

Each of these was a review finding at least once.

- **`/join/*`, `/device/*` and `/slots/*` are public to the route guard.** Every load and action
  there checks `locals.user` itself.
- **Never return `locals.user` whole from a load** (it carries the phone number and invite
  token). After an action changes the signed-in person's own row, write the change into
  `locals.user`, or a form post without scripts renders stale data.
- **Load data is part of the privacy surface.** The slot page's responses are compared byte for
  byte across slot states for people who are not the owner's friend. Add a field only on the
  views it applies to, never unconditionally.
- **Tokens are capabilities.** Never print or log a URL or path under `/join/` or `/device/`
  (`handleError` logs the route id). Only manifest codes pass `sessionId` to `createDeviceLink`.
  Switch a browser's session only through `signInAs`.
- **Forms work before scripts load.** Named actions, POST then redirect, `<details>` confirms
  (`ConfirmDetails`), values typed before hydration kept. Scripted posts use `enhanceInPlace` so
  a tap with no signal keeps the page. Status lines are always rendered and only their text
  changes; a control is never `disabled` while it has focus.
- **A positioned element inside a card needs `isolation: isolate`** on the card, or it takes
  taps above the sticky bottom bar.
- **Push:** `notify*` return at once and never throw; recipients are chosen through
  `getSlotForViewer` at send time; endpoint URLs and keys are never logged or returned.
- **Browser tests**
  - One server, one database and one in-memory rate limiter are shared by every test: never
    browser-test a limit; keep dead invite links and wrong sign-in codes to the documented few.
  - The server has real VAPID keys and a real sender: a test person with a subscription row
    never has a friend or a slot, and no test taps "Send a test notification" (`e2e/push.ts`).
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
- `src/lib/server/<domain>/` — pure server logic per domain (`slots`, `friends`, `auth`, `push`).
  Route files stay thin and call these.
- `src/routes/<feature>/` — one folder per screen; `+page.server.ts` for loads and form actions.
- `src/lib/components/` — shared UI pieces. `src/lib/time.ts` — time-zone helpers.
- `src/service-worker/` — the PWA service worker (push display).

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
  `hooks.server.ts` and the layout belong to the foundation issue; later issues change them only
  where their own text says so. If you need something they lack, say so in the PR body.
- Don't push directly to `main` or `develop`. Don't skip hooks or force-push without the human's
  say-so.
- **An unclaimed slot must never look like rejection.** No "0 responses" counts, no history of
  missed slots; expired slots simply disappear for everyone, the owner included.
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
