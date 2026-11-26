# Status

## Last session

2026-11-26 — Idea researched and scoped (see `DECISIONS.md`). Repo bootstrapped: SvelteKit
hello-world builds green, house docs written, wave 1 issues filed.

## In progress

Wave 1 (MVP) is being built on `develop` from the GitHub issues.

## Verify command (read by the orchestrate skill)

- **Dev (tailnet only):** `npm run dev -- --host` → http://100.102.96.122:5173
- **Integrated build for friends' phones:** `./deploy.sh develop` (added by the deploy issue)
  runs the container on `127.0.0.1:8083`; the owner exposes it once with
  `tailscale funnel --bg --https=10000 http://127.0.0.1:8083`
  → https://serverche.tail8236e9.ts.net:10000
- Push notifications and the service worker only work over HTTPS, so test those on the Funnel URL,
  not the dev server.

## Next steps

1. Build and merge wave 1 into `develop`.
2. Owner runs the Funnel command and verifies on their own phone.
3. One iPhone friend tests install + notifications before the link goes to everyone.
