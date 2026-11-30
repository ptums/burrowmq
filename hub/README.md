# Run your own Burrow hub

The hub is the cloud end of Burrow. Devices keep messages on their own disk and sync them here when the link is up. The hub is a plain NATS server with JetStream, so it runs on any cloud or on your own hardware. Nothing in Burrow is tied to 1 provider.

You can use the hosted hub at `hub.burrowmq.com` instead (see [burrowmq.com](https://burrowmq.com)), or run this one. The device side is the same either way: only the hub address and the device badge change.

```text
  Device                                       Your hub (any Linux server)
 ┌──────────────────────────────┐   TLS        ┌──────────────────────────────┐
 │ agent -> SDK -> leaf store   │  :7422       │ NATS + JetStream             │
 │ burrow-sync                  │ ───────────▶ │ INGEST: 1 copy per ID, 24 h  │
 └──────────────────────────────┘              └──────────────────────────────┘
```

## What is in this folder

| File | What it is |
| --- | --- |
| `hub.conf` | The hub's NATS config. Values that differ per server come from `BURROW_HUB_*` settings |
| `.env.example` | Those settings, with notes |
| `docker-compose.yml` | The hub in Docker |
| `ingest.json`, `setup-hub.sh` | The cloud inbox stream (INGEST) and a script that makes and checks it |
| `deploy/` | Recipes: Docker on any provider, systemd on a small server, and the AWS Lightsail example |
| `test-e2e.sh` | A full test on your machine: a throwaway hub, a device leaf, the SDK and burrow-sync |

## Set it up (about 30 minutes)

You need a Linux server with a public DNS name (here `hub.example.com`), Docker, and on your own machine [`nsc`](https://github.com/nats-io/nsc) and the [`nats` CLI](https://github.com/nats-io/natscli).

**1. Make your own trust chain with nsc.** The operator is the root of trust. Each device gets its own badge (a JWT), which you can revoke in seconds if a device is lost.

```bash
nsc add operator --sys --name MYCO
nsc edit operator --account-jwt-server-url nats://127.0.0.1:4222
nsc add account APP
nsc edit account APP --js-enable 1
nsc add user --account APP admin
nsc add user --account APP device01
nsc generate config --nats-resolver --sys-account SYS --config-file resolver.conf
```

In `resolver.conf`, set `dir: '/data/jwt'` (Docker) or `dir: '/var/lib/nats/jwt'` (systemd). `resolver.conf` holds public keys only. The private keys stay in your nsc keystore, never on the hub and never in a repo.

**2. Get a TLS certificate** for `hub.example.com`, for example with `certbot certonly --standalone -d hub.example.com`. Put it in `tls/hub.pem` (the full chain) and `tls/hub.key`.

**3. Start the hub.**

```bash
cp .env.example .env    # set BURROW_HUB_ADVERTISE=hub.example.com:7422
docker compose up -d
```

**4. Load your account and make the inbox.** Run these with an SSH tunnel to the hub's client port (`ssh -N -L 4222:127.0.0.1:4222 you@hub.example.com`):

```bash
nsc push --all
NATS_URL=nats://127.0.0.1:4222 NATS_CREDS=<path to admin.creds> ./setup-hub.sh
```

It prints `OK: the hub is ready for devices`.

**5. Point a device at it.** On the device, with its badge (SDK 0.4.0, not on npm yet):

```bash
npx @burrowmq/sdk up --hub hub.example.com --creds device01.creds
```

The device store's leaf now dials your hub. The output shows `hub.connected`. If the hub is not reachable, `up` still works and messages wait on the device. If your certificate comes from your own CA, add `--ca ca.pem`. With a public CA such as Let's Encrypt, the system CA store may be enough with no CA file, but this repo has not tested that yet.

Running your own NATS server on the device? Add the same link to its config:

```text
leafnodes { remotes: [ { url: "nats-leaf://hub.example.com:7422", credentials: "/etc/nats/device01.creds" } ] }
```

Then run burrow-sync on the device (`../sync`). Messages arrive in INGEST on subjects `ingest.<site>.<lane>.<topic>`.

## Test it on your machine

```bash
./test-e2e.sh
```

It needs Docker, nsc, the nats CLI, jq, openssl, Node and Go, and takes about 1 minute. It uses a temp folder for every key and removes everything when it ends. It prints `PASS: device -> leaf -> TLS -> hub -> INGEST, kept once`.

## Limits

- 1 hub server keeps 1 copy of each message and has no uptime promise. For production, run a 3-server JetStream cluster.
- Account limits, usage metering and the web console of the hosted hub are not in this folder.
- Running your own hub is free under the Apache License 2.0. Offering it to others under the Burrow name needs permission: see [../TRADEMARKS.md](../TRADEMARKS.md).
