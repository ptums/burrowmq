#!/usr/bin/env bash
# End-to-end test of this hub folder, with nothing outside a temp folder:
#   1. a throwaway NATS operator, account and badges (nsc, in the temp folder only)
#   2. a self-signed certificate for the name "hub"
#   3. this hub in Docker (docker-compose.yml), then ./setup-hub.sh
#   4. "burrow up --hub" starts the device store, linked to the hub over TLS with a device badge,
#      makes the lanes and saves 1 message
#   5. burrow-sync forwards it
#   6. the hub's INGEST holds that message exactly once, even after a repeat
#   7. a new hub link keeps the messages that wait on the device
# Needs: docker, nsc, nats (CLI), jq, openssl, node, go. Takes about 1 minute.
# Ports: 2 free ports on 127.0.0.1 only. Nothing is published to other machines.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
tmp="$(mktemp -d)"
project="burrowhubtest$$"
sync_pid=""
# Free ports on 127.0.0.1 for the hub client port and the leaf.
free_port() {
  node -e "const s=require(\"net\").createServer();s.listen(0,\"127.0.0.1\",()=>{console.log(s.address().port);s.close()})"
}
hub_port=$(free_port)
leaf_port=$(free_port)

cleanup() {
  if [ -n "$sync_pid" ]; then
    kill "$sync_pid" 2>/dev/null || true
    wait "$sync_pid" 2>/dev/null || true
  fi
  docker rm -f "${project}-device" >/dev/null 2>&1 || true
  docker volume rm "${project}-device" >/dev/null 2>&1 || true
  (cd "$tmp/hub" && docker compose -p "$project" down -v >/dev/null 2>&1) || true
  rm -rf "$tmp"
}
trap cleanup EXIT

say() {
  echo "== $*"
}

say "1. throwaway operator in $tmp/nsc"
nscx() {
  nsc -H "$tmp/nsc" "$@"
}
nscx add operator --sys --name TESTOP >/dev/null 2>&1
nscx edit operator --account-jwt-server-url nats://127.0.0.1:${hub_port} >/dev/null 2>&1
nscx add account APP >/dev/null 2>&1
nscx edit account APP --js-enable 1 >/dev/null 2>&1
nscx add user --account APP admin >/dev/null 2>&1
nscx add user --account APP device01 >/dev/null 2>&1
creds="$tmp/nsc/creds/TESTOP/APP"

say "2. hub folder, resolver and certificate"
mkdir -p "$tmp/hub/tls"
cp "$here/hub.conf" "$here/docker-compose.yml" "$here/setup-hub.sh" "$here/ingest.json" "$tmp/hub/"
nscx generate config --nats-resolver --sys-account SYS --config-file "$tmp/hub/resolver.conf" >/dev/null 2>&1
# The resolver keeps account JWTs in the JetStream volume.
sed -i.bak "s#dir: .*#dir: '/data/jwt'#" "$tmp/hub/resolver.conf"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=hub" -addext "subjectAltName=DNS:hub" \
  -keyout "$tmp/hub/tls/hub.key" -out "$tmp/hub/tls/hub.pem" >/dev/null 2>&1
chmod 644 "$tmp/hub/tls/hub.key"
cat > "$tmp/hub/.env" <<EOF
BURROW_HUB_ADVERTISE=hub:7422
EOF
# Test-only ports, so the test never clashes with a store already on 4222.
cat > "$tmp/hub/compose.test.yml" <<EOF
services:
  hub:
    ports: !override
      - "127.0.0.1:${hub_port}:4222"
EOF

say "3. hub up"
(cd "$tmp/hub" && docker compose -p "$project" -f docker-compose.yml -f compose.test.yml up -d >/dev/null 2>&1)
# The hub starts with the system account only. Push the APP account to it, as on a real hub.
for _ in $(seq 50); do
  if nscx push --all >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done
export NATS_URL=nats://127.0.0.1:${hub_port} NATS_CREDS="$creds/admin.creds"
unset NATS_CONTEXT
for _ in $(seq 50); do
  if nats account info >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done
if ! nats account info >/dev/null 2>&1; then
  echo "FAIL: the admin badge can't reach the hub"
  (cd "$tmp/hub" && docker compose -p "$project" logs --tail 20)
  exit 1
fi
"$tmp/hub/setup-hub.sh"

say "4. burrow up --hub: the device store, linked to the hub"
# A test-only container name and network, and HOME in the temp folder, so nothing touches a real store.
up_json=$(cd "$repo/sdk" && HOME="$tmp" BURROW_CONTAINER="${project}-device" BURROW_DOCKER_NETWORK="${project}_default" \
  node --import tsx src/cli.ts up --port "$leaf_port" --site device01 --json \
  --hub hub --creds "$creds/device01.creds" --ca "$tmp/hub/tls/hub.pem")
echo "$up_json" | jq -c '{ok, store, hub, lanes}'
if [ "$(echo "$up_json" | jq -r .hub.connected)" != "true" ]; then
  echo "FAIL: the store did not link to the hub"
  docker logs "${project}-device" 2>&1 | tail -20
  exit 1
fi

say "5. burrow-sync forwards the message"
(cd "$repo/sync" && go build -o "$tmp/burrow-sync" .)
BURROW_SOURCE_URL=nats://127.0.0.1:${leaf_port} "$tmp/burrow-sync" >"$tmp/sync.log" 2>&1 &
sync_pid=$!

count() {
  nats stream info INGEST -j | jq -r .state.messages
}
for _ in $(seq 100); do
  if [ "$(count)" = "1" ]; then
    break
  fi
  sleep 0.2
done

say "6. a repeat with the same ID, sent straight to the hub: INGEST must still hold 1 copy"
nats pub ingest.device01.critical.burrow.hello '{"repeat":true}' -H "Nats-Msg-Id:burrow-hello-device01" >/dev/null 2>&1
sleep 1
subject=$(nats stream get INGEST 1 -j | jq -r .subject)
echo "INGEST messages: $(count), subject: $subject"
if [ "$(count)" = "1" ] && [ "$subject" = "ingest.device01.critical.burrow.hello" ]; then
  echo "PASS: device -> leaf -> TLS -> hub -> INGEST, kept once"
else
  echo "FAIL"
  cat "$tmp/sync.log"
  exit 1
fi

say "7. a new hub link keeps waiting messages, and an unreachable hub is not an error"
kill "$sync_pid" 2>/dev/null || true
wait "$sync_pid" 2>/dev/null || true
sync_pid=""
# The leaf is local, with no badge: drop the hub admin badge for this 1 publish.
env -u NATS_CREDS nats -s "nats://127.0.0.1:${leaf_port}" pub site.device01.bulk.readings.temp '{"celsius":61}' >/dev/null
relink_json=$(cd "$repo/sdk" && HOME="$tmp" BURROW_CONTAINER="${project}-device" BURROW_DOCKER_NETWORK="${project}_default" \
  node --import tsx src/cli.ts up --port "$leaf_port" --site device01 --json \
  --hub nowhere.invalid --creds "$creds/device01.creds")
echo "$relink_json" | jq -c '{ok, store, hub, lanes}'
store=$(echo "$relink_json" | jq -r .store)
connected=$(echo "$relink_json" | jq -r .hub.connected)
bulk=$(echo "$relink_json" | jq -r '.lanes[] | select(.lane == "bulk") | .waiting')
if [ "$store" = "relinked" ] && [ "$connected" = "false" ] && [ "$bulk" = "1" ]; then
  echo "PASS: relinked to a new hub, the waiting message is still on the device"
else
  echo "FAIL: expected store=relinked, connected=false, bulk waiting=1"
  exit 1
fi
