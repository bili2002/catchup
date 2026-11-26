# 10 — Deploy: Docker container on serverche behind Tailscale Funnel

## Status

The app can be deployed with one command, and a container built from this work is running on the
box.

**Verify command (for `STATUS.md`):**

- **Dev (tailnet only):** `npm run dev -- --host` → http://100.102.96.122:5173
- **Integrated build for friends' phones:** `./deploy.sh develop` (any branch name works; the
  default is `develop`). It builds `origin/<branch>` from a fresh clone, restarts the `catchup`
  container on `127.0.0.1:8083` and verifies it: `/health` is 200, a form post with the public
  address as `Origin` is accepted, and one with another `Origin` gets 403.
- **Public address:** https://serverche.tail8236e9.ts.net:10000, once the owner has run
  `tailscale funnel --bg --https=10000 http://127.0.0.1:8083` (one time; the script prints this
  command and never runs it).

**Where things live on the box:**

- Database: `~/catchup-data/catchup.db` (mounted in the container at `/data`).
- Backups: `~/catchup-data/backups/<UTC time>/`, one per deploy, taken while the container is
  stopped; the newest 7 are kept. A folder ending in `-failed` holds the database of a deploy
  that was rolled back; those are never deleted automatically.
- Settings and secrets: `~/.config/catchup.env` (mode 600). The first deploy creates it with
  `DATABASE_URL`, `ORIGIN`, `ADDRESS_HEADER`, `XFF_DEPTH`, `SETUP_TOKEN`, the VAPID key pair and
  `VAPID_SUBJECT`. Later deploys never rewrite it; they check it (database path, `ORIGIN`, mode)
  before building anything. Losing the VAPID keys invalidates every push
  subscription.
- Images: `catchup:latest` (running) and `catchup:previous` (what ran before the last deploy).

**First account:** while nobody has joined, the script prints the setup link
(`<public address>/join/<SETUP_TOKEN>`). The route itself arrives with the join issue.

**Not verified:** whether Tailscale Funnel sends `X-Forwarded-For` (see the last decision below).
Check it on the public address once the owner has run the Funnel command.

## Decision

**[2026-11-26] A failed deploy puts back both the previous image and the previous database**
What: `deploy.sh` builds first, then stops the old container, copies the database and starts the
new one. If the new one does not answer `/health` in 60 seconds (`HEALTH_TIMEOUT` changes this),
the script prints its log, moves the current database files to `backups/<time>-failed/`, copies
the backup just taken back into place, starts the previous image with the same flags and exits
non-zero, saying what is running.
Why: The new version may already have migrated the database. The previous version on a newer
schema can answer `/health` and still fail in its routes, so only "old code on old data" is known
to work. Nothing is deleted: the set-aside files hold anything written during the failed minute.

**[2026-11-26] The image is built from a fresh clone, and installs without running scripts**
What: `deploy.sh` clones `origin/<branch>` from GitHub into a temporary directory and builds
there. Both image stages use `npm ci --ignore-scripts`.
Why: A clone cannot pick up uncommitted work or a stale local branch. better-sqlite3 ships its
prebuilt binary inside the package, but npm still runs `node-gyp rebuild` for it on install, and
node-gyp stops at once when Python is missing, as it is in `node:22-slim`. With scripts skipped
the prebuilt binary is loaded as is. ("No compiler needed" in `CLAUDE.md` holds only this way; on
the box itself `npm ci` works because Python happens to be installed.)

**[2026-11-26] The container runs as the user who deploys, on the loopback address only**
What: `docker run --user <owner's uid>:<gid>`, `-p 127.0.0.1:8083:3000`, `--restart
unless-stopped`. The script creates `~/catchup-data` itself and refuses to run as root.
Why: The database and its backups stay owned by the owner and can be read with ordinary tools.
If Docker had to create the data directory it would belong to root and the server could not
write to it. Binding to loopback leaves Tailscale as the only way in.

**[2026-11-26] One deploy at a time**
What: The script takes a lock on `~/catchup-data/.deploy.lock`; a second run exits at once with
"another deploy is running" and changes nothing.
Why: Two runs interleaving "stop, back up, start" could back up a half-written database or start
two containers fighting over the same name.

**[2026-11-26] `ADDRESS_HEADER` makes a missing `X-Forwarded-For` an error, not a fallback**
What: The env file sets `ADDRESS_HEADER=x-forwarded-for` and `XFF_DEPTH=1`. With those set,
`getClientAddress()` throws when a request arrives without the header ("Address header was
specified … but is absent from request"). Code that needs the visitor's address must catch that
and fall back to one shared rate-limit bucket. The deploy script's own test posts send the header.
Why: The issue assumed a missing header would quietly mean one shared bucket; on these versions it
would instead be an error page for every visitor on any route that reads the address, if Funnel
turned out not to send the header.
