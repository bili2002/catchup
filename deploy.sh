#!/usr/bin/env bash
# Build the catchup image from a branch on GitHub and (re)start the container on this box.
#
#   ./deploy.sh              # deploys origin/develop
#   ./deploy.sh <branch>     # deploys origin/<branch>
#
# In order:
#   1. checks an existing ~/.config/catchup.env, then clones origin/<branch> into a temporary
#      directory and builds the image from that clone, never from the working tree;
#   2. on the first run creates ~/.config/catchup.env (mode 600);
#   3. stops the running container, copies the database to ~/catchup-backups/<time>/ and starts
#      the new container on 127.0.0.1:8083 only;
#   4. waits for /health to answer 200, then moves the image tags, keeps the newest 7 backups,
#      checks that form posts are accepted from the public address and from nowhere else, and
#      prints the first-time setup link while nobody has joined yet.
#
# If the new container does not answer /health with 200, the previous image is started again
# on the database as it was before this run (the failed run's files are kept in
# ~/catchup-backups/<time>-failed/), and the script exits non-zero. If the script itself is
# cut short (Ctrl-C, a dropped session, its output closed, any failing step):
#   - while the old container is only stopped: it is started again; the database is untouched;
#   - after the new container was started but before /health passed: the same full rollback;
#   - after /health passed: the new version stays.
#
# The script does not change how the box is reached from outside. It ends by printing the one
# command the owner runs once to publish the port.
#
# HEALTH_TIMEOUT=<seconds> (default 60): how long the new container gets to answer /health.
set -euo pipefail

CONTAINER=catchup
IMAGE=catchup
PORT=8083
DATA_DIR="$HOME/catchup-data" # mounted into the container at /data; holds only the database
# Backups and the lock are kept where the container cannot reach them.
BACKUP_DIR="$HOME/catchup-backups"
OLD_BACKUP_DIR="$DATA_DIR/backups" # where backups lived before; moved on the next run
KEEP_BACKUPS=7
# The database first. SQLite in WAL mode keeps committed data in the other two after a hard stop.
DB_FILES=(catchup.db catchup.db-wal catchup.db-shm)
DB_FILE="$DATA_DIR/${DB_FILES[0]}"
DB_IN_CONTAINER="/data/${DB_FILES[0]}"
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
# No leading zeros: bash would read 08 as a broken octal number.
[[ "$HEALTH_TIMEOUT" =~ ^(0|[1-9][0-9]*)$ ]] || die "HEALTH_TIMEOUT must be a whole number of seconds without leading zeros, got '$HEALTH_TIMEOUT'"
[[ "$(id -u)" -ne 0 ]] || die "run this as the owner, not as root: the database must stay owned by the owner"
for tool in docker git curl flock openssl; do
	command -v "$tool" >/dev/null || die "'$tool' is not installed"
done
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REMOTE="$(git -C "$REPO" remote get-url origin)" || die "$REPO has no 'origin' remote to deploy from"

# Created here, by the owner, so that Docker does not create the data directory as root.
(
	umask 077
	mkdir -p "$DATA_DIR" "$BACKUP_DIR" "$(dirname "$ENV_FILE")"
)

# One deploy at a time. The lock goes away with the process, however it ends.
exec 9>"$BACKUP_DIR/.deploy.lock"
flock -n 9 || die "another deploy is running (it holds $BACKUP_DIR/.deploy.lock); nothing was changed"

# --- state, and what happens when the script ends early ---

# Where the swap stands:
#   idle         nothing has been touched yet
#   old_stopped  the previous container is stopped but still there; the database is untouched
#   new_started  the previous container is gone; the new one may have changed the database
#   done         the new container answered /health
STATE=idle
PREVIOUS_IMAGE="" # image id of the container that ran before this deploy, if there was one
BACKUP=""         # this run's finished backup folder, if a database existed
WORK=""
ENV_TMP=""
HEALTH_CODE="none yet"

on_exit() {
	local status=$? # first, before anything can change it
	# Nothing may stop the recovery below: not a failing command, not another signal, and not
	# a message that cannot be written because the terminal or the output pipe is gone.
	set +e
	trap '' INT TERM HUP PIPE
	if [[ "$STATE" == old_stopped || "$STATE" == new_started ]]; then
		echo "error: the deploy ended part-way through the swap (exit status $status); putting things back" >&2
		recover || true
		[[ "$status" -ne 0 ]] || status=1
	fi
	[[ -z "$WORK" ]] || rm -rf "$WORK"
	[[ -z "$ENV_TMP" ]] || rm -f "$ENV_TMP"
	exit "$status"
}
trap on_exit EXIT
# A signal becomes an ordinary exit, so on_exit runs for Ctrl-C, a dropped session and a
# closed output pipe too.
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap 'exit 141' PIPE

# --- helpers ---

# The value of NAME in the env file ('' if absent): everything after the first '=', quotes
# included, which is how Docker reads it. The check before the build makes sure every line is
# NAME=value and no name appears twice, so this and Docker cannot disagree.
env_value() { env_grep -m1 "^$1=" | cut -d= -f2-; }

# grep over the env file, byte for byte (LC_ALL=C, -a): a byte that is not valid text must
# neither make grep skip the file as "binary" nor stop a pattern from matching its line.
env_grep() { LC_ALL=C grep -a "$@" "$ENV_FILE" || true; }

# Prints the id of the container named $CONTAINER, or nothing when there is none.
# Fails when Docker could not be asked, which is not the same as "there is none".
container_id() { docker ps -aq --no-trunc --filter "name=^${CONTAINER}\$"; }

have_backups() { [[ -n "$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -print -quit)" ]]; }

# The ONE place a container is started, so a rollback starts it exactly like a deploy.
# It runs as the invoking user (the database files stay owned by them), without Linux
# capabilities, and never on an empty database while backups of an earlier one exist.
run_container() {
	if [[ ! -f "$DB_FILE" ]] && have_backups; then
		echo "error: $DB_FILE is missing although $BACKUP_DIR holds backups; not starting on an empty database" >&2
		return 1
	fi
	docker run -d --name "$CONTAINER" --restart unless-stopped --init \
		--security-opt no-new-privileges --cap-drop ALL \
		-p "127.0.0.1:$PORT:3000" -v "$DATA_DIR:/data" \
		--env-file "$ENV_FILE" --user "$(id -u):$(id -g)" "$1" >/dev/null
}

# wait_healthy <seconds>: true once /health answers 200. HEALTH_CODE is the last status seen
# (000 = no answer).
wait_healthy() {
	local deadline=$((SECONDS + $1))
	while ((SECONDS < deadline)); do
		HEALTH_CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BASE/health" || true)"
		if [[ "$HEALTH_CODE" == 200 ]]; then return 0; fi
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

# Copies the database files to a new backup folder and sets BACKUP. The copy is made under a
# temporary name and renamed when complete, so a folder named like a backup is always whole.
# Called as `back_up || ...`, which switches `set -e` off inside: every step is checked by hand.
back_up() {
	local name partial file
	name="$(date -u +%Y%m%dT%H%M%SZ)" || return 1
	partial="$BACKUP_DIR/.partial-$name"
	rm -rf -- "$BACKUP_DIR"/.partial-* || return 1 # left by a run that was killed while copying
	if [[ -e "$BACKUP_DIR/$name" ]]; then
		echo "error: $BACKUP_DIR/$name exists already" >&2
		return 1
	fi
	mkdir "$partial" || return 1
	for file in "${DB_FILES[@]}"; do
		if [[ -f "$DATA_DIR/$file" ]]; then cp -p "$DATA_DIR/$file" "$partial/" || return 1; fi
	done
	mv -T "$partial" "$BACKUP_DIR/$name" || return 1
	BACKUP="$BACKUP_DIR/$name"
}

# Keeps the newest $KEEP_BACKUPS backups and, whatever its name sorts as, this run's own.
# Only folders named exactly like a backup are considered, so "<time>-failed" folders stay.
prune_backups() {
	local old
	find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended \
		-regex '.*/[0-9]{8}T[0-9]{6}Z' | sort | head -n -"$KEEP_BACKUPS" |
		while IFS= read -r old; do
			if [[ "$old" != "$BACKUP" ]]; then rm -rf -- "$old"; fi
		done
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

# Puts this run's backup back as the live database; the files it replaces go to
# "<backup>-failed". The copy is made first, under another name in the data directory, so the
# only moment without a database is between two renames. If that moment is where it stops,
# run_container and the next deploy refuse to start rather than create an empty database.
# Only called from recover: `set -e` is off, every step is checked by hand.
restore_backup() {
	local failed="$BACKUP-failed" staged="$DATA_DIR/.restoring" file i
	rm -rf -- "$staged" && mkdir "$staged" || {
		echo "error: could not create $staged. The database in $DATA_DIR is still the failed run's; the backup is in $BACKUP." >&2
		return 1
	}
	for file in "${DB_FILES[@]}"; do
		if [[ -f "$BACKUP/$file" ]]; then
			cp -p "$BACKUP/$file" "$staged/" || {
				echo "error: could not copy $BACKUP/$file to $staged. The database in $DATA_DIR is still the failed run's; the backup is in $BACKUP." >&2
				return 1
			}
		fi
	done
	mkdir "$failed" || {
		echo "error: could not create $failed. The database in $DATA_DIR is still the failed run's; the backup is in $BACKUP." >&2
		return 1
	}
	for file in "${DB_FILES[@]}"; do # the database goes first...
		if [[ -f "$DATA_DIR/$file" ]]; then
			mv "$DATA_DIR/$file" "$failed/" || {
				echo "error: could not move $DATA_DIR/$file to $failed. The backup is in $BACKUP; the failed run's files are in $failed and $DATA_DIR." >&2
				return 1
			}
		fi
	done
	for ((i = ${#DB_FILES[@]} - 1; i >= 0; i--)); do # ...and comes back last: present means complete
		file="${DB_FILES[i]}"
		if [[ -f "$staged/$file" ]]; then
			mv "$staged/$file" "$DATA_DIR/" || {
				echo "error: could not move $staged/$file into place. The backup is in $BACKUP; the failed run's files are in $failed." >&2
				return 1
			}
		fi
	done
	rmdir "$staged" || true
	echo ">> Database put back from $BACKUP; the failed run's files are kept in $failed" >&2
	return 0 # the restore succeeded even if that message could not be written
}

# recover: the swap did not finish. Puts the box back the way it was before this run and says
# exactly what is running now. Returns 0 only if the previous version is up and healthy.
# Always called as `recover || true`, which switches `set -e` off inside: every step is checked
# by hand, and a step that fails stops the recovery with a message instead of pressing on.
# Messages are not steps: none of them decides what happens next, so one that cannot be
# written (terminal gone) changes nothing.
recover() {
	local state="$STATE" left
	STATE=recovering
	trap '' INT TERM HUP PIPE # from here on an interrupt would only make things worse

	if [[ "$state" == old_stopped ]]; then
		# Ctrl-C also kills the `docker stop` that was running, while Docker carries on stopping
		# the container. Waiting for that stop to finish keeps it from undoing the start below.
		docker stop -t 30 "$CONTAINER" >/dev/null 2>&1 || true
		if ! docker start "$CONTAINER" >/dev/null; then
			echo "error: the previous container could not be started again (cause above). Nothing is running on $BASE. The database was not changed. To recover: docker start $CONTAINER, or run ./deploy.sh again." >&2
			return 1
		fi
		if wait_healthy 60; then
			echo ">> The previous container was started again and /health answers $HEALTH_CODE. The database was not changed." >&2
			return 0
		fi
		echo "error: the previous container was started again but does not answer /health with 200 (last status: $HEALTH_CODE). The database was not changed. Look at: docker logs $CONTAINER" >&2
		return 1
	fi

	docker stop -t 10 "$CONTAINER" >/dev/null 2>&1 || true
	docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
	if ! left="$(container_id)"; then
		echo "error: Docker could not be asked whether the container '$CONTAINER' is gone (cause above), so no database file was moved. What is running is unknown. This run's backup: ${BACKUP:-none (there was no database)}." >&2
		return 1
	fi
	if [[ -n "$left" ]]; then
		echo "error: the container '$CONTAINER' could not be removed, so no database file was moved. Look at it with: docker ps -a --filter name=$CONTAINER. This run's backup: ${BACKUP:-none (there was no database)}." >&2
		return 1
	fi

	if [[ -n "$BACKUP" ]]; then
		# The new version may already have migrated the database, which the previous version
		# cannot be trusted to read. Its files are set aside, not deleted.
		restore_backup || {
			echo "error: the database could not be put back (cause above). Nothing is running on $BASE." >&2
			return 1
		}
	fi

	if [[ -z "$PREVIOUS_IMAGE" ]]; then
		echo "error: there was no earlier container to go back to. Nothing is running on $BASE. ${BACKUP:+The database is as it was before this run (from $BACKUP). }Run ./deploy.sh again once the cause is fixed." >&2
		return 1
	fi
	if ! run_container "$PREVIOUS_IMAGE"; then
		echo "error: the previous image (${PREVIOUS_IMAGE:7:12}) could not be started either (cause above). Nothing is running on $BASE." >&2
		return 1
	fi
	if wait_healthy 60; then
		echo ">> Rolled back: container '$CONTAINER' runs the previous image (${PREVIOUS_IMAGE:7:12}) on the database as it was before this run; /health answers $HEALTH_CODE." >&2
		return 0
	fi
	docker logs --tail 50 "$CONTAINER" 1>&2 || true
	echo "error: the previous image (${PREVIOUS_IMAGE:7:12}) does not answer /health with 200 either (last status: $HEALTH_CODE). That container is left running for inspection: docker logs $CONTAINER" >&2
	return 1
}

# fail_deploy <cause>: the new container is not usable. Shows why and its log, then recovers.
fail_deploy() {
	echo "error: $1" >&2
	echo "---- log of the new container (last 200 lines) ----" >&2
	docker logs --tail 200 "$CONTAINER" 1>&2 || true
	echo "---- end of log ----" >&2
	recover || true
	die "the deploy failed; what is running now is described above"
}

# --- before anything is built or stopped ---

# Backups used to live inside the data directory, where the container could delete them.
if [[ -d "$OLD_BACKUP_DIR" ]]; then
	moved=0
	for entry in "$OLD_BACKUP_DIR"/*; do
		[[ -e "$entry" ]] || continue
		[[ ! -e "$BACKUP_DIR/${entry##*/}" ]] || die "cannot move $entry to $BACKUP_DIR: that name is taken there. Sort the two folders out by hand; the running container was not touched."
		mv "$entry" "$BACKUP_DIR/"
		moved=$((moved + 1))
	done
	rmdir "$OLD_BACKUP_DIR" || die "$OLD_BACKUP_DIR still holds something after its backups were moved (cause above); the running container was not touched"
	say "Moved $moved backup folder(s) from $OLD_BACKUP_DIR to $BACKUP_DIR, out of the container's reach"
fi
rm -f "$DATA_DIR/.deploy.lock" # the lock file's old place

if [[ ! -f "$DB_FILE" ]] && have_backups; then
	newest="$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended \
		-regex '.*/[0-9]{8}T[0-9]{6}Z' | sort | tail -n 1)"
	die "$DB_FILE is missing although $BACKUP_DIR holds backups: an earlier run was probably interrupted while putting a database back. Deploying now would start on an empty database. No container or database file was touched.
  To put a copy back:
    1. move anything still in $DATA_DIR out of the way first (a leftover ${DB_FILES[1]} or ${DB_FILES[2]} would be replayed onto the copy; a .restoring folder holds the copy that was being put back);
    2. cp -p ${newest:-$BACKUP_DIR/<time>}/${DB_FILES[0]}* $DATA_DIR/   (or another backup);
    3. run this again.
  To start over with an empty database on purpose, move $BACKUP_DIR aside and run this again."
fi

if [[ -e "$ENV_FILE" ]]; then
	[[ -r "$ENV_FILE" ]] || die "$ENV_FILE exists but cannot be read"
	if [[ "$(stat -c %a "$ENV_FILE")" != 600 ]]; then
		chmod 600 "$ENV_FILE"
		say "Tightened $ENV_FILE to mode 600"
	fi
	# Only line numbers and names are ever printed, never values.
	odd_lines="$(env_grep -nvE '^([A-Za-z_][A-Za-z0-9_]*=.*|#.*|[[:space:]]*)$' | cut -d: -f1 | tr '\n' ' ')"
	[[ -z "$odd_lines" ]] || die "$ENV_FILE: line(s) ${odd_lines% } are not NAME=value, a # comment or blank. Nothing else was changed."
	twice="$(env_grep -oE '^[A-Za-z_][A-Za-z0-9_]*=' | sort | uniq -d | tr -d '=' | tr '\n' ' ')"
	[[ -z "$twice" ]] || die "$ENV_FILE sets ${twice% } more than once; keep one line for each name. Nothing else was changed."
	[[ "$(env_value DATABASE_URL)" == "$DB_IN_CONTAINER" ]] || die "$ENV_FILE must contain DATABASE_URL=$DB_IN_CONTAINER (that is where $DATA_DIR is mounted and what gets backed up). Nothing else was changed."
	[[ "$(env_value ORIGIN)" =~ ^https?://[^/[:space:]]+/?$ ]] || die "$ENV_FILE must contain ORIGIN=<the public address, like $PUBLIC_ORIGIN>: without it the server cannot tell its own forms from another site's. Nothing else was changed."
fi

# --- 1. build from a clean clone ---
WORK="$(mktemp -d -t catchup-deploy.XXXXXX)"
# umask 022: files copied into the image must be readable by its non-root user.
(
	umask 022
	git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$BRANCH" -- "$REMOTE" "$WORK/src"
) || die "could not clone branch '$BRANCH' from $REMOTE"
say "Building origin/$BRANCH @ $(git -C "$WORK/src" log -1 --format='%h — %s')"
old_candidate="$(docker image inspect "$IMAGE:candidate" --format '{{.Id}}' 2>/dev/null || true)"
docker build -t "$IMAGE:candidate" \
	--label "catchup.revision=$(git -C "$WORK/src" rev-parse HEAD)" "$WORK/src"
drop_if_untagged "$old_candidate" # an earlier build that never went live

# --- 2. env file (first run only; an existing one was checked above) ---
if [[ ! -e "$ENV_FILE" ]]; then
	create_env_file
	say "Created $ENV_FILE (mode 600) with a new SETUP_TOKEN and VAPID key pair. Keep it: push subscriptions depend on those keys."
fi
ORIGIN="$(env_value ORIGIN)"
ORIGIN="${ORIGIN%/}" # browsers send the Origin header without a trailing slash

# --- 3. swap the container ---
existing="$(container_id)" || die "Docker could not be asked whether a '$CONTAINER' container exists (cause above). Nothing was stopped."
if [[ -n "$existing" ]]; then
	PREVIOUS_IMAGE="$(docker container inspect "$CONTAINER" --format '{{.Image}}')"
	say "Stopping the running container"
	STATE=old_stopped
	docker stop -t 30 "$CONTAINER" >/dev/null
fi
if [[ -f "$DB_FILE" ]]; then
	back_up || die "could not back up $DB_FILE (cause above)"
	say "Database copied to $BACKUP"
else
	say "No database at $DB_FILE yet: nothing to back up"
fi
STATE=new_started
if [[ -n "$PREVIOUS_IMAGE" ]]; then docker rm "$CONTAINER" >/dev/null; fi

say "Starting the new container on 127.0.0.1:$PORT"
run_container "$IMAGE:candidate" || fail_deploy "the new container could not be started (cause above)"

# --- 4. verify ---
wait_healthy "$HEALTH_TIMEOUT" || fail_deploy "$BASE/health did not answer 200 within ${HEALTH_TIMEOUT}s (last status: $HEALTH_CODE; 000 means no answer)"
[[ -f "$DB_FILE" ]] || fail_deploy "the server is healthy but $DB_FILE does not exist: $DATA_DIR is not what the container has at /data"
STATE=done
say "/health: $HEALTH_CODE"

# Only now do the tags move, so catchup:latest always names a build that answered /health and
# catchup:previous the one that ran before it. (`docker ps` shows the container's image by id.)
old_previous="$(docker image inspect "$IMAGE:previous" --format '{{.Id}}' 2>/dev/null || true)"
old_latest="$(docker image inspect "$IMAGE:latest" --format '{{.Id}}' 2>/dev/null || true)"
if [[ -n "$PREVIOUS_IMAGE" ]]; then
	docker tag "$PREVIOUS_IMAGE" "$IMAGE:previous" || die "the new container is running and healthy, but $IMAGE:previous could not be tagged (cause above)"
fi
docker tag "$IMAGE:candidate" "$IMAGE:latest" || die "the new container is running and healthy, but $IMAGE:latest could not be tagged (cause above)"
docker rmi "$IMAGE:candidate" >/dev/null || true # removes the tag only
drop_if_untagged "$old_previous"
drop_if_untagged "$old_latest"
prune_backups || say "warning: could not remove old backups in $BACKUP_DIR"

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
[[ "$same" =~ ^[1-5][0-9][0-9]$ && "$other" =~ ^[1-5][0-9][0-9]$ ]] || die "a test post to $BASE/join/invalid got no answer (status 000 above), so the Origin check could not be made. The new container is left running."
[[ "$same" != 403 ]] || die "the server refuses form posts from its own public address ($ORIGIN): friends could not join or post. Check ORIGIN in $ENV_FILE. The new container is left running."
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

# The port friends use is the one in ORIGIN (443 when it names none).
public_port="$(printf '%s' "$ORIGIN" | sed -nE 's#^https?://[^/]*:([0-9]+)$#\1#p')"
say "Deployed origin/$BRANCH @ $(git -C "$WORK/src" rev-parse --short HEAD) on $BASE"
say "To make it public the owner runs, once:"
echo "       tailscale funnel --bg --https=${public_port:-443} http://127.0.0.1:$PORT"
say "Public address: $ORIGIN"
