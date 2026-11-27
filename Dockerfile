# Catchup: one Node process (SvelteKit + adapter-node) with SQLite on a mounted volume.
# Built and started by ./deploy.sh; see README.md "Deploy".

FROM node:22-slim AS build
WORKDIR /app
# .npmrc carries engine-strict, so a base image older than SvelteKit needs fails here, loudly.
COPY package.json package-lock.json .npmrc ./
# --ignore-scripts: better-sqlite3 ships a prebuilt binary, but npm would still run
# `node-gyp rebuild` for it, and node-gyp stops without Python (this image has none).
RUN npm ci --ignore-scripts
COPY . .
# The build only checks that DATABASE_URL is set; it neither opens the file nor keeps the value.
ENV DATABASE_URL=/tmp/build-only.db
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
# adapter-node bundles everything except `dependencies`, so only those are installed here.
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
# The server applies migrations from <cwd>/drizzle on first use; build/ does not contain them.
COPY drizzle ./drizzle
# For the owner, by hand: `docker exec catchup node scripts/reset-link.mjs` (README, "Locked out").
COPY scripts/reset-link.mjs ./scripts/reset-link.mjs
COPY --from=build /app/build ./build
USER node
EXPOSE 3000
CMD ["node", "build"]
