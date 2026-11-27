# Catchup

A private web page for finding a friend who is free to talk. Post "I'm free 18:00–19:00"; your
friends see it in a feed; the first to claim it gets the call.

## Develop

```sh
cp .env.example .env
npm ci
npm run dev -- --host
```

## Check before a PR

```sh
npm run check && npm run lint && npm run test:unit -- --run && npm run build
```

## Deploy

The app runs as one Docker container on the home server, reachable from outside through Tailscale
Funnel.

```sh
./deploy.sh            # builds origin/develop and restarts the container
./deploy.sh <branch>   # the same for another branch
```

The script clones the branch from GitHub into a temporary directory, builds the image there,
backs up the database, swaps the container and checks it (`/health`, and that form posts are
accepted from the public address only). If the new version does not come up, it starts the
previous one again on the database as it was, and exits non-zero.

Publishing the port is a one-time step the owner does by hand; the script only prints the
command. On the first run it also prints a setup link; opening it creates the first account.

Where the database, backups and settings live, and what a failed or interrupted deploy does, is in
[docs/changes/10-deploy.md](docs/changes/10-deploy.md).

## Locked out

Someone who forgot their password needs a reset link: a one-time address, good for 24 hours,
where they choose a new one. The owner makes these in the app. When the app cannot be used for it
(the owner is the one locked out), make one on the home server:

```sh
docker exec catchup node scripts/reset-link.mjs               # lists everyone: id | username | name
docker exec catchup node scripts/reset-link.mjs <username>    # prints the link
docker exec catchup node scripts/reset-link.mjs <id>          # the same, for someone with no username yet
```

Open the printed link (or send it to the person). Choosing the new password signs them out
everywhere else, and a newer link for the same person replaces an older unused one. The link is a
key: don't paste it anywhere it will be kept.

See `CLAUDE.md` for conventions, `STATUS.md` for where things stand, `DECISIONS.md` for why.
