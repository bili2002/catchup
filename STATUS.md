# Status

## Last session

2026-11-27 — Wave 1 (MVP) built and merged into `develop`: all ten issues (#1–#10), each through
a plan gate, a local green gate and a cold review. `develop` is deployed in the `catchup`
container on the home server. Awaiting the owner's verification on real phones, then promotion to
`main`.

## What exists

- Join by personal invite link, no passwords; friends are per-person connections.
- Post a slot ("I'm free 18:00–19:00") with one-tap presets; feed grouped by day; claim, release
  and cancel with a call hand-off (WhatsApp / phone).
- Share a slot into a chat, with a link preview and a join-from-link path.
- Installable (Home Screen) with a sign-in hand-off for Apple devices and a typed sign-in code as
  the fallback.
- Opt-in push notifications with a test button that reports what the push service answered.
- One-command deploy with backup and rollback.

Per-issue detail, decisions and known edges are in `docs/changes/<issue>-*.md`; they are folded
into this file and `DECISIONS.md` at promotion.

## Verify command (read by the orchestrate skill)

- **Dev (tailnet only):** `npm run dev -- --host` → http://100.102.96.122:5173. Forms, share and
  push do not fully work there (plain http).
- **Integrated build:** `./deploy.sh develop` builds `origin/develop` from a fresh clone, backs up
  the database to `~/catchup-backups/`, restarts the `catchup` container on `127.0.0.1:8083` and
  verifies it (`/health` 200; a form post with the public address as `Origin` accepted, another
  `Origin` refused). On failure it rolls back the image and the database.
- **Public address:** https://serverche.tail8236e9.ts.net:10000, once the owner has run, one time,
  `tailscale funnel --bg --https=10000 http://127.0.0.1:8083` (the script prints this command and
  never runs it). Form posts are accepted only through this address.
- **First account:** `<public address>/join/<SETUP_TOKEN>`; the token is in
  `~/.config/catchup.env`. It works only while nobody has joined.
- **Local gate (CI is not running for this repo):**
  `npm run check && npm run lint && npm run test:unit -- --run && npm run build && npm run test:e2e:docker`

## Not verified on real devices

Nobody on the build side has an iPhone, and real push delivery needs the public address.

- iPhone: Add to Home Screen, whether the installed app opens on the "Sign in as …" screen (the
  manifest `start_url` hand-off) or needs the typed code, the notification permission prompt,
  delivery, and what tapping a notification opens.
- Android: the installed app's look, push delivery through the phone's browser (its push service
  must be on the allowlist in `src/lib/server/push/subscriptions.ts`; the screen names a refused
  host).
- Link previews in WhatsApp, iMessage and Telegram.
- Whether Tailscale Funnel forwards `X-Forwarded-For`. If it does not, all visitors share one
  rate-limit bucket (five wrong typed sign-in codes from anyone lock that path for ten minutes;
  ten dead invite links lock joining for ten minutes).

## Open decisions for the owner

- The cap on "a friend is free" notifications: 2 per poster per 6 hours (`POSTED_PUSH_LIMIT`,
  `POSTED_PUSH_WINDOW_MS`); later posts appear in the feed without a push and the poster is not
  told.
- GitHub Actions is not running (account billing); the local gate is the merge gate. Fixing
  billing or making the repo public restores CI.

## Next steps

1. Owner runs the Funnel command, creates the first account, and walks the verify checklist on
   their own phone.
2. One friend with an iPhone tests install, sign-in hand-off and notifications before the link
   goes to everyone.
3. Promote `develop` → `main` (`promote-develop`), folding `docs/changes/` into this file and
   `DECISIONS.md`.
4. Next wave from `IDEAS.md`.
