#!/usr/bin/env bash
# Run the Playwright tests inside the official Playwright image.
# serverche lacks Chromium's system libraries, and each container gets its own
# network namespace, so parallel worktrees don't fight over the preview port.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./node_modules/@playwright/test/package.json').version")
exec docker run --rm --ipc=host \
	--user "$(id -u):$(id -g)" \
	-e HOME=/tmp -e CI=1 -e DATABASE_URL="${DATABASE_URL:-e2e.db}" \
	-v "$PWD":/work -w /work \
	"mcr.microsoft.com/playwright:v${version}-noble" \
	npx playwright test "$@"
