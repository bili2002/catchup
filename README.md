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

| What                    | Where                                                        |
| ----------------------- | ------------------------------------------------------------ |
| Container and image     | `catchup`, listening on `127.0.0.1:8083` only                |
| Database                | `~/catchup-data/catchup.db`                                  |
| Backups (newest 7 kept) | `~/catchup-data/backups/<UTC time>/`                         |
| Settings and secrets    | `~/.config/catchup.env` (mode 600, created by the first run) |
| Public address          | `https://serverche.tail8236e9.ts.net:10000`                  |

Publishing the port is a one-time step the owner does by hand; the script only prints the
command:

```sh
tailscale funnel --bg --https=10000 http://127.0.0.1:8083
```

On the first run the script prints a setup link; opening it creates the first account. The link
stops working, and is no longer printed, once someone has joined.

See `CLAUDE.md` for conventions, `STATUS.md` for where things stand, `DECISIONS.md` for why.
