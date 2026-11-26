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
accepted from the public address only). If the new version does not come up, or the script is
interrupted, it starts the previous one again on the database as it was, and exits non-zero.

Publishing the port is a one-time step the owner does by hand; the script only prints the
command. On the first run it also prints a setup link; opening it creates the first account.

Where the database, backups and settings live, and why the script behaves as it does, is in
[docs/changes/10-deploy.md](docs/changes/10-deploy.md).

See `CLAUDE.md` for conventions, `STATUS.md` for where things stand, `DECISIONS.md` for why.
