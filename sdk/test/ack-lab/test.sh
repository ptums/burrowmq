#!/usr/bin/env bash
# Ack lab: proves that 1 device's acks can't delete another device's messages (ARD step 3.13 in
# ptums/burrow), with no "$JS.ACK.>" deny on the links, and that migrateLanes() moves a running
# device from the shared "sync" consumer to "sync-<site>" with nothing lost and no doubles.
#
#   device a (leaf) ─┐
#                    ├── hub (INGEST)      burrow-sync drains device a
#   device b (leaf) ─┘
#
# Checks:
#   1. With the old shared name, an ack on a deletes b's unconfirmed messages (the bug, shown).
#   2. With sync-<site>, b keeps its unconfirmed messages.
#   3. migrateLanes() on a lane with "sync", while burrow-sync runs and the hub is down: the lane
#      gets sync-a, burrow-sync finds it by itself, and all 40 messages reach the hub once.
#
# Needs: Docker, the nats CLI, jq, Go, and pnpm install in sdk/. Ports 14522 to 14524 on 127.0.0.1.
# Undo: ./test.sh clean
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
cd "$here"

IMAGE=nats:2.11.17
NET=acklab
HUB=nats://127.0.0.1:14522
A=nats://127.0.0.1:14523
B=nats://127.0.0.1:14524
sync_pid=""
log="$(mktemp)"

clean() {
  if [ -n "$sync_pid" ]; then
    kill "$sync_pid" 2> /dev/null || true
    wait "$sync_pid" 2> /dev/null || true
  fi
  docker rm -f acklab-hub acklab-a acklab-b > /dev/null 2>&1 || true
  docker network rm "$NET" > /dev/null 2>&1 || true
}

if [ "${1:-}" = "clean" ]; then
  clean
  echo "cleaned"
  exit 0
fi
trap clean EXIT

sdk() { (cd "$repo/sdk" && node --import tsx "$here/sdk.ts" "$@"); }
msgs() { nats -s "$1" stream info "$2" -j | jq .state.messages; }
fail=0
check() {
  if [ "$2" = "$3" ]; then
    echo "PASS $1"
  else
    echo "FAIL $1: got $2, want $3"
    fail=1
  fi
}

# crossack <consumer on a> <consumer on b>: b takes its 3 messages and does not confirm them, like
# a batch while the hub is down. a takes and confirms its own 3. Prints what b still holds.
crossack() {
  for site in a b; do
    url=$A
    if [ "$site" = b ]; then
      url=$B
    fi
    for i in 1 2 3; do
      nats -s "$url" pub "site.$site.critical.check" "$site-$i" > /dev/null 2>&1
    done
  done
  nats -s "$B" consumer next CRITICAL "$2" --count 3 --no-ack > /dev/null 2>&1
  nats -s "$A" consumer next CRITICAL "$1" --count 3 --ack > /dev/null 2>&1
  sleep 2
  msgs "$B" CRITICAL
}

reset_lanes() {
  for url in "$A" "$B"; do
    nats -s "$url" stream rm -f CRITICAL > /dev/null 2>&1 || true
    nats -s "$url" stream rm -f BULK > /dev/null 2>&1 || true
  done
}

clean
docker network create "$NET" > /dev/null
docker run -d --name acklab-hub --network "$NET" --network-alias hub -p 127.0.0.1:14522:4222 \
  -v "$here/hub.conf:/c.conf:ro" "$IMAGE" -c /c.conf > /dev/null
docker run -d --name acklab-a --network "$NET" -p 127.0.0.1:14523:4222 \
  -v "$here/leaf.conf:/c.conf:ro" "$IMAGE" -c /c.conf -n device-a > /dev/null
docker run -d --name acklab-b --network "$NET" -p 127.0.0.1:14524:4222 \
  -v "$here/leaf.conf:/c.conf:ro" "$IMAGE" -c /c.conf -n device-b > /dev/null
sleep 3
nats -s "$HUB" stream add INGEST --config "$repo/hub/ingest.json" > /dev/null

sdk legacy "$A" a
sdk legacy "$B" b
check "1 shared name: an ack on a deletes b's messages (the bug)" "$(crossack sync sync)" 0

reset_lanes
sdk setup "$A" a
sdk setup "$B" b
check "2a this SDK names the consumer per site" "$(sdk names "$A")" sync-a
check "2b sync-<site>: b keeps its unconfirmed messages" "$(crossack sync-a sync-b)" 3

reset_lanes
sdk legacy "$A" a
(cd "$repo/sync" && go build -o "$here/.burrow-sync" .)
BURROW_SOURCE_URL=$A "$here/.burrow-sync" > "$log" 2>&1 &
sync_pid=$!
for i in $(seq 1 20); do
  nats -s "$A" pub site.a.critical.order "n-$i" -H "Nats-Msg-Id:a-$i" > /dev/null 2>&1
done
sleep 3
docker pause acklab-hub > /dev/null
for i in $(seq 21 40); do
  nats -s "$A" pub site.a.critical.order "n-$i" -H "Nats-Msg-Id:a-$i" > /dev/null 2>&1
done
sleep 2
check "3a migrateLanes() changes both lanes with the hub down" "$(sdk migrate "$A" a)" CRITICAL,BULK
check "3b the lane now has only sync-a" "$(sdk names "$A")" sync-a
docker unpause acklab-hub > /dev/null
sleep 25
check "3c burrow-sync found sync-a by itself" "$(grep -c 'CRITICAL: now using consumer sync-a' "$log")" 1
check "3d the hub has all 40 messages, once each" "$(msgs "$HUB" INGEST)" 40
check "3e device a has nothing left to send" "$(msgs "$A" CRITICAL)" 0

rm -f "$here/.burrow-sync"
if [ "$fail" = 0 ]; then
  echo "ALL PASS"
else
  echo "SOME FAILED. burrow-sync log:"
  tail -20 "$log"
  exit 1
fi
