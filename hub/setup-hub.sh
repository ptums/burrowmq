#!/usr/bin/env bash
# Makes the hub's INGEST stream, or checks it. Safe to run again.
#
#   ./setup-hub.sh          make INGEST if it is missing, then check it
#   ./setup-hub.sh check    only check: INGEST exists and drops repeats for 24 hours
#
# INGEST is the cloud inbox. burrow-sync sends every device message to ingest.<site>.<lane>...,
# and INGEST keeps 1 copy of each message ID for 24 hours, so a retry never makes a second copy.
#
# It uses the nats CLI's normal settings. Point it at the hub's client port with an admin badge
# from your own account, for example:
#   NATS_URL=nats://127.0.0.1:4222 NATS_CREDS=~/burrow-hub/admin.creds ./setup-hub.sh
# Needs: nats (CLI) and jq.
set -euo pipefail
cd "$(dirname "$0")"
WANT_NS=86400000000000   # 24 hours in nanoseconds, the same as ingest.json

check() {
  local got
  got=$(nats stream info INGEST -j | jq -r .config.duplicate_window)
  echo "INGEST duplicate window: $((got / 1000000000 / 3600)) h"
  if (( got < WANT_NS )); then
    echo "FAIL: under 24 h. Fix it with: nats stream edit INGEST --dupe-window=24h"
    exit 1
  fi
  echo "OK: the hub is ready for devices"
}

case "${1:-setup}" in
  check)
    check
    ;;
  setup)
    if nats stream info INGEST >/dev/null 2>&1; then
      echo "INGEST exists"
    else
      nats stream add --config ingest.json >/dev/null
      echo "INGEST made"
    fi
    check
    ;;
  *)
    sed -n '2,13p' "$0"
    exit 2
    ;;
esac
