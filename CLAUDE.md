# Catchup — project notes for Claude

A private, mobile-first web page for the owner and their friends to find someone to call. You
post "I'm free 18:00–19:00"; your friends see it in a feed (and as a push notification if they
opted in); the first friend to claim the slot gets the call. The call itself happens on
WhatsApp / FaceTime / the phone. Most friends are on iPhone, the owner is on Android.

Solo developer; code is authored by Claude workers picking up GitHub issues. Read `STATUS.md`
first for where we are, then `DECISIONS.md` for "why", then `IDEAS.md` for "what's next".

## Key facts

- **Stack:** SvelteKit 3 (Svelte 5 runes, TypeScript) + `adapter-node`; SQLite via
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
  prove a non-friend can't see or claim.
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
  served in dev. `$service-worker` is removed; use `version` from `$app/env`.
- **Database:** Drizzle `migrate()` works on `:memory:`; with better-sqlite3 `.run().changes` is
  synchronous. better-sqlite3 13 ships prebuilt binaries (no compiler needed).
- **Build:** adapter-node bundles everything except `dependencies` (`better-sqlite3`, `web-push`);
  `build/` does not contain `drizzle/`. `web-push` 4 has named ESM exports only.
- The share and clipboard browser APIs need a secure context, which the plain-http tailnet dev
  address is not.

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
