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

See `CLAUDE.md` for conventions, `STATUS.md` for where things stand, `DECISIONS.md` for why.
