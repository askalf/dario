#!/usr/bin/env bash
# Asks the host that runs the askalf-dario container one fixed question over ssh: doctor (`dario
# doctor --obedience`), version (the running /app/package.json version) or image (the image name and
# when the container was created). The key opens nothing else there: its account's only command
# answers these three words.
#
# The key, the host's address and its host key come from the job's secrets (DARIO_DOOR_KEY,
# DARIO_DOOR_HOST, DARIO_DOOR_HOST_KEY), which a fork's pull request never receives. They are written
# under the job's own RUNNER_TEMP, which the runner empties when the job ends. The exit status is
# the remote command's, or 255 when ssh itself failed (no connection, the host key or the key refused).
set -euo pipefail
case "${1-}" in
  doctor|version|image) ;;
  *) echo "usage: dario-door.sh doctor|version|image" >&2; exit 2 ;;
esac
: "${DARIO_DOOR_KEY:?the job has no DARIO_DOOR_KEY secret}"
: "${DARIO_DOOR_HOST:?the job has no DARIO_DOOR_HOST secret}"
: "${DARIO_DOOR_HOST_KEY:?the job has no DARIO_DOOR_HOST_KEY secret}"
d="${RUNNER_TEMP:?dario-door.sh runs inside a job}/dario-door"
mkdir -p "$d"
chmod 700 "$d"
(
  umask 077
  printf '%s\n' "$DARIO_DOOR_KEY" > "$d/key"
  printf '%s %s\n' "$DARIO_DOOR_HOST" "$DARIO_DOOR_HOST_KEY" > "$d/known_hosts"
)
exec ssh -F none -T -i "$d/key" \
  -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$d/known_hosts" -o GlobalKnownHostsFile=/dev/null \
  "dario-door@$DARIO_DOOR_HOST" "$1"
