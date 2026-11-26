#!/usr/bin/env bash
# Build the catchup image from a branch on GitHub and (re)start the container on this box.
#
#   ./deploy.sh              # deploys origin/develop
#   ./deploy.sh <branch>     # deploys origin/<branch>
#
# In order:
#   1. clones origin/<branch> into a temporary directory and builds the image from that clone,
#      never from the working tree;
#   2. on the first run creates ~/.config/catchup.env (mode 600); on later runs it only checks
#      the file, before building;
#   3. stops the running container, copies the database to ~/catchup-data/backups/<time>/
#      (the newest 7 are kept) and starts the new container on 127.0.0.1:8083 only;
#   4. waits for /health, checks that form posts are accepted from the public address and from
#      nowhere else, and prints the first-time setup link while nobody has joined yet.
#
# If the new container does not become healthy, the previous image is started again on the
# database as it was before this run (the failed run's files are kept beside the backup), and
# the script still exits non-zero.
#
# The script does not change how the box is reached from outside. It ends by printing the one
# command the owner runs once to publish the port.
#
# HEALTH_TIMEOUT=<seconds> (default 60): how long the new container gets to answer /health.
set -euo pipefail

CONTAINER=catchup
IMAGE=catchup
PORT=8083
DATA_DIR="$HOME/catchup-data"
BACKUP_DIR="$DATA_DIR/backups"
KEEP_BACKUPS=7
DB_FILE="$DATA_DIR/catchup.db"
DB_IN_CONTAINER=/data/catchup.db
ENV_FILE="$HOME/.config/catchup.env"
PUBLIC_ORIGIN=https://serverche.tail8236e9.ts.net:10000
BASE="http://127.0.0.1:$PORT"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-60}"

say() { echo ">> $*"; }
die() {
	echo "error: $*" >&2
	exit 1
}

# --- arguments and preconditions ---
[[ $# -le 1 ]] || die "usage: ./deploy.sh [branch]"
BRANCH="${1:-develop}"
git check-ref-format --branch "$BRANCH" >/dev/null 2>&1 || die "not a branch name: '$BRANCH' (usage: ./deploy.sh [branch])"
[[ "$HEALTH_TIMEOUT" =~ ^[0-9]+$ ]] || die "HEALTH_TIMEOUT must be a number of seconds, got '$HEALTH_TIMEOUT'"
[[ "$(id -u)" -ne 0 ]] || die "run this as the owner, not as root: the database must stay owned by the owner"
for tool in docker git curl flock openssl; do
	command -v "$tool" >/dev/null || die "'$tool' is not installed"
done
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REMOTE="$(git -C "$REPO" remote get-url origin)" || die "$REPO has no 'origin' remote to deploy from"

# Created here, by the owner, so that Docker does not create the data directory as root.
(
	umask 077
	mkdir -p "$BACKUP_DIR" "$(dirname "$ENV_FILE")"
)

# One deploy at a time. The lock goes away with the process, however it ends.
exec 9>"$DATA_DIR/.deploy.lock"
flock -n 9 || die "another deploy is running (it holds $DATA_DIR/.deploy.lock); nothing was changed"

WORK=""
ENV_TMP=""
cleanup() {
	[[ -z "$WORK" ]] || rm -rf "$WORK"
	[[ -z "$ENV_TMP" ]] || rm -f "$ENV_TMP"
}
trap cleanup EXIT

# --- helpers ---

# The first value of NAME in the env file ('' if absent). Docker reads the file the same way:
# everything after the first '=' is the value, quotes included.
env_value() { { grep -m1 "^$1=" "$ENV_FILE" || true; } | cut -d= -f2-; }

# The ONE place the run flags live, so a rollback starts the container exactly like a deploy.
# The container runs as the invoking user, so the database files stay owned by them.
run_container() {
	docker run -d --name "$CONTAINER" --restart unless-stopped \
		-p "127.0.0.1:$PORT:3000" -v "$DATA_DIR:/data" \
		--env-file "$ENV_FILE" --user "$(id -u):$(id -g)" "$1" >/dev/null
}

# wait_healthy <seconds>: true once /health answers 200.
wait_healthy() {
	local deadline=$((SECONDS + $1))
	while ((SECONDS < deadline)); do
		if curl -fs -o /dev/null --max-time 5 "$BASE/health"; then return 0; fi
		sleep 1
	done
	return 1
}

# Removes a catchup image that has just lost its last tag. Never touches a tagged image.
drop_if_untagged() {
	local id="$1" tags
	[[ -n "$id" ]] || return 0
	tags="$(docker image inspect "$id" --format '{{len .RepoTags}}' 2>/dev/null)" || return 0
	if [[ "$tags" == 0 ]]; then docker rmi "$id" >/dev/null 2>&1 || true; fi
}

# Copies the database and, when present, its -wal and -shm files (SQLite in WAL mode keeps
# committed data in them after a hard stop). Sets BACKUP. Returns non-zero on any failure;
# every step is checked by hand because `set -e` is off inside a function called from `if`.
back_up() {
	local file target
	target="$BACKUP_DIR/$(date -u +%Y%m%dT%H%M%SZ)"
	mkdir "$target" || return 1 # also fails, on purpose, if that folder already exists
	BACKUP="$target"
	for file in "$DB_FILE" "$DB_FILE-wal" "$DB_FILE-shm"; do
		if [[ -f "$file" ]]; then cp -p "$file" "$BACKUP/" || return 1; fi
	done
}

# Keeps the newest $KEEP_BACKUPS backups. Only directories named exactly like a backup are
# considered, so the "<time>-failed" folders of a rollback are never deleted.
prune_backups() {
	local old
	find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended \
		-regex '.*/[0-9]{8}T[0-9]{6}Z' | sort | head -n -"$KEEP_BACKUPS" |
		while IFS= read -r old; do rm -rf -- "$old"; done
}

create_env_file() {
	local keys public private
	keys="$(docker run --rm --network none "$IMAGE:candidate" \
		node_modules/.bin/web-push generate-vapid-keys --json)"
	public="$(printf '%s' "$keys" | sed -n 's/.*"publicKey":"\([A-Za-z0-9_-]\+\)".*/\1/p')"
	private="$(printf '%s' "$keys" | sed -n 's/.*"privateKey":"\([A-Za-z0-9_-]\+\)".*/\1/p')"
	[[ -n "$public" && -n "$private" ]] || die "web-push in the image did not print a VAPID key pair; $ENV_FILE was not created"
	# Written beside the real file (mktemp makes it mode 600) and renamed, so a half-written
	# file can never be mistaken for a finished one.
	ENV_TMP="$(mktemp "$ENV_FILE.XXXXXX")"
	cat >"$ENV_TMP" <<EOF
# Created by catchup's deploy.sh on $(date -u +%Y-%m-%d). Holds secrets: never commit or paste it.
DATABASE_URL=$DB_IN_CONTAINER
ORIGIN=$PUBLIC_ORIGIN
ADDRESS_HEADER=x-forwarded-for
XFF_DEPTH=1
SETUP_TOKEN=$(openssl rand -hex 32)
VAPID_PUBLIC_KEY=$public
VAPID_PRIVATE_KEY=$private
VAPID_SUBJECT=$PUBLIC_ORIGIN
EOF
	chmod 600 "$ENV_TMP"
	mv "$ENV_TMP" "$ENV_FILE"
	ENV_TMP=""
}

# fail_deploy <cause>: the new container is not usable. Shows why, then puts the box back the
# way it was before this run, and exits non-zero saying exactly what is running now.
# (`set -e` is off in here, because it is called after `||`: every step is checked by hand.)
fail_deploy() {
	local failed file
	echo "error: $1" >&2
	echo "---- log of the failed container (last 200 lines) ----" >&2
	docker logs --tail 200 "$CONTAINER" 1>&2 || true
	echo "---- end of log ----" >&2
	docker stop -t 10 "$CONTAINER" >/dev/null 2>&1 || true
	docker rm -f "$CONTAINER" >/dev/null 2>&1 || true

	[[ -n "$PREVIOUS_IMAGE" ]] || die "the deploy failed and there is no earlier container to go back to. Nothing is running on $BASE. $DATA_DIR and $ENV_FILE are kept."

	if [[ -n "$BACKUP" ]]; then
		# The new version may already have migrated the database, which the previous version
		# cannot be trusted to read. Its files are set aside, not deleted.
		failed="$BACKUP-failed"
		mkdir "$failed" || die "the deploy failed, and so did the rollback (could not create $failed). Nothing is running on $BASE; the backup is in $BACKUP."
		for file in "$DB_FILE" "$DB_FILE-wal" "$DB_FILE-shm"; do
			if [[ -f "$file" ]]; then
				mv "$file" "$failed/" || die "the deploy failed, and so did the rollback (could not move $file to $failed). Nothing is running on $BASE; the backup is in $BACKUP."
			fi
		done
		cp -p "$BACKUP"/catchup.db* "$DATA_DIR/" || die "the deploy failed, and so did the rollback (could not copy $BACKUP back). Nothing is running on $BASE; the failed run's database is in $failed."
		echo ">> Database put back from $BACKUP; the failed run's files are kept in $failed" >&2
	fi

	run_container "$PREVIOUS_IMAGE" || die "the deploy failed, and the previous image (${PREVIOUS_IMAGE:7:12}) could not be started either. Nothing is running on $BASE."
	if wait_healthy 60; then
		die "the deploy failed and was rolled back: container '$CONTAINER' runs the previous image (${PREVIOUS_IMAGE:7:12}) on the database as it was before this run, and /health answers 200."
	fi
	docker logs --tail 50 "$CONTAINER" 1>&2 || true
	die "the deploy failed, and the previous image (${PREVIOUS_IMAGE:7:12}) does not answer /health either. That container is left running for inspection: docker logs $CONTAINER"
}

# An existing env file is checked before anything is built or stopped.
if [[ -e "$ENV_FILE" ]]; then
	[[ -r "$ENV_FILE" ]] || die "$ENV_FILE exists but cannot be read"
	[[ "$(env_value DATABASE_URL)" == "$DB_IN_CONTAINER" ]] || die "$ENV_FILE must contain DATABASE_URL=$DB_IN_CONTAINER (that is where $DATA_DIR is mounted and what gets backed up). Nothing was changed."
	if [[ "$(stat -c %a "$ENV_FILE")" != 600 ]]; then
		chmod 600 "$ENV_FILE"
		say "Tightened $ENV_FILE to mode 600"
	fi
	[[ -n "$(env_value ORIGIN)" ]] || die "$ENV_FILE has no ORIGIN=: without it the server cannot tell its own forms from another site's. Nothing else was changed."
fi

# --- 1. build from a clean clone ---
WORK="$(mktemp -d -t catchup-deploy.XXXXXX)"
# umask 022: files copied into the image must be readable by its non-root user.
(
	umask 022
	git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$BRANCH" -- "$REMOTE" "$WORK/src"
) || die "could not clone branch '$BRANCH' from $REMOTE"
say "Building origin/$BRANCH @ $(git -C "$WORK/src" log -1 --format='%h — %s')"
docker build -t "$IMAGE:candidate" \
	--label "catchup.revision=$(git -C "$WORK/src" rev-parse HEAD)" "$WORK/src"

# --- 2. env file (first run only; an existing one was checked above) ---
if [[ ! -e "$ENV_FILE" ]]; then
	create_env_file
	say "Created $ENV_FILE (mode 600) with a new SETUP_TOKEN and VAPID key pair. Keep it: push subscriptions depend on those keys."
fi
ORIGIN="$(env_value ORIGIN)"

# --- 3. swap the container ---
PREVIOUS_IMAGE=""
BACKUP=""
if docker container inspect "$CONTAINER" >/dev/null 2>&1; then
	PREVIOUS_IMAGE="$(docker container inspect "$CONTAINER" --format '{{.Image}}')"
fi
old_previous="$(docker image inspect "$IMAGE:previous" --format '{{.Id}}' 2>/dev/null || true)"
old_latest="$(docker image inspect "$IMAGE:latest" --format '{{.Id}}' 2>/dev/null || true)"
[[ -z "$PREVIOUS_IMAGE" ]] || docker tag "$PREVIOUS_IMAGE" "$IMAGE:previous"
docker tag "$IMAGE:candidate" "$IMAGE:latest"
docker rmi "$IMAGE:candidate" >/dev/null # removes the tag only
drop_if_untagged "$old_previous"
drop_if_untagged "$old_latest"

if [[ -n "$PREVIOUS_IMAGE" ]]; then
	say "Stopping the running container"
	docker stop -t 30 "$CONTAINER" >/dev/null
fi
if [[ -f "$DB_FILE" ]]; then
	if back_up; then
		say "Database copied to $BACKUP"
		prune_backups || say "warning: could not remove old backups in $BACKUP_DIR"
	else
		[[ -z "$BACKUP" ]] || rm -rf -- "$BACKUP" # an incomplete copy must not pass for a backup
		BACKUP=""
		if [[ -n "$PREVIOUS_IMAGE" ]] && docker start "$CONTAINER" >/dev/null; then
			die "could not back up $DB_FILE (cause above). The previous container was started again; nothing else changed."
		fi
		die "could not back up $DB_FILE (cause above). Nothing is running on $BASE."
	fi
else
	say "No database at $DB_FILE yet: nothing to back up"
fi
[[ -z "$PREVIOUS_IMAGE" ]] || docker rm "$CONTAINER" >/dev/null

say "Starting the new container on 127.0.0.1:$PORT"
run_container "$IMAGE:latest" || fail_deploy "docker could not start the new container (cause above)"

# --- 4. verify ---
wait_healthy "$HEALTH_TIMEOUT" || fail_deploy "$BASE/health did not answer 200 within ${HEALTH_TIMEOUT}s"
[[ -f "$DB_FILE" ]] || fail_deploy "the server is healthy but $DB_FILE does not exist: $DATA_DIR is not what the container has at /data"
say "/health: 200 $(curl -s --max-time 5 "$BASE/health")"

# The server compares a form post's Origin header with ORIGIN. Behind the proxy both are the
# public address; here the proxy's headers are sent by hand. /join/<unknown> must not be 403.
post_status() {
	curl -s -o /dev/null -w '%{http_code}' --max-time 10 -X POST \
		-H "Origin: $1" -H 'X-Forwarded-For: 127.0.0.1' \
		-H 'Content-Type: application/x-www-form-urlencoded' --data 'check=1' \
		"$BASE/join/invalid" || true
}
same="$(post_status "$ORIGIN")"
other="$(post_status https://other.invalid)"
say "Form post with Origin $ORIGIN: $same (must not be 403)"
say "Form post with Origin https://other.invalid: $other (must be 403)"
[[ "$same" =~ ^[1-5][0-9][0-9]$ && "$same" != 403 ]] || die "the server refuses form posts from its own public address ($ORIGIN): friends could not join or post. Check ORIGIN in $ENV_FILE. The new container is left running."
[[ "$other" == 403 ]] || die "the server accepts form posts from another site: ORIGIN from $ENV_FILE is not in effect. The new container is left running."

users="$(docker exec "$CONTAINER" node --input-type=module -e "
import Database from 'better-sqlite3';
const db = new Database(process.env.DATABASE_URL, { readonly: true, fileMustExist: true });
console.log(db.prepare('select count(*) as n from users').get().n);
")" || die "the new container is running, but the people in its database could not be counted (cause above)"
if [[ "$users" == 0 ]]; then
	setup_token="$(env_value SETUP_TOKEN)"
	if [[ -n "$setup_token" ]]; then
		say "Nobody has joined yet. First-time setup link (works until the first person joins):"
		echo "       $ORIGIN/join/$setup_token"
	else
		say "Nobody has joined yet and $ENV_FILE has no SETUP_TOKEN, so there is no setup link."
	fi
else
	say "People in the database: $users (no setup link is shown once someone has joined)"
fi

say "Deployed origin/$BRANCH @ $(git -C "$WORK/src" rev-parse --short HEAD) on $BASE"
say "To make it public the owner runs, once:"
echo "       tailscale funnel --bg --https=10000 http://127.0.0.1:$PORT"
say "Public address: $ORIGIN"
