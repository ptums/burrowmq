# @burrowmq/sdk

Offline-first messaging for software on edge devices: gateways, controllers, kiosks, field equipment.

`send()` saves each message on the device's own disk and returns in milliseconds, with or without internet. burrow-sync then moves it to the Burrow cloud hub when the link allows: the **critical** lane first, then **bulk**. Each message keeps its ID, so a retry never makes a second copy.

Built on [NATS JetStream](https://docs.nats.io/nats-concepts/jetstream). Apache 2.0.

> **Status: early preview (0.x).** The API may change. Tested results, known gaps and prices: [AGENTS.md](https://github.com/ptums/burrowmq/blob/main/AGENTS.md) and [burrowmq.com](https://burrowmq.com).

## Quick start (1 minute)

1. Start the device store (Node 18 or newer, and Docker):

   ```bash
   npx @burrowmq/sdk up
   ```

   This starts a NATS server with JetStream in Docker (the `burrow-device` container, on `127.0.0.1:4222` only), makes the 2 lanes and saves 1 test message. Run it again and the message is kept once. Add `--json` for 1 line of JSON. `npx @burrowmq/sdk status` shows what waits to sync, and `npx @burrowmq/sdk down` stops the store (the messages stay on disk).

   To link the store to a hub, add `--hub <address> --creds <device badge>`. The hub is [your own, on any cloud](https://github.com/ptums/burrowmq/tree/main/hub). Only the address and the badge change.

   No Docker? Run any NATS server with JetStream on the port first (`nats-server -js -sd ./burrow-data`), and `up` uses it. The same thing by hand:

   ```bash
   docker run -d --name burrow-device -p 127.0.0.1:4222:4222 -v burrow-device:/data nats:2.11 -js -sd /data
   ```

2. Install the SDK in your project (Node 18 or newer):

   ```bash
   npm install @burrowmq/sdk
   ```

3. Send a message:

   ```js
   import { Burrow } from "@burrowmq/sdk";

   const burrow = await Burrow.connect({ site: "device01" });
   const result = await burrow.send("critical", "orders.new", { order: 42 }, { id: "order-42" });
   console.log(result); // { id: "order-42", seq: 1, duplicate: false }
   await burrow.close();
   ```

   Send the same `id` again and you get `duplicate: true`: the device keeps 1 copy.

A full example is in `examples/quickstart.mjs`.

`examples/field-agent.mjs` is a small AI agent for a Linux device. It reads the CPU temperature and load, asks an on-site model (Ollama) whether each reading is normal, a warning or an alert, and falls back to simple rules when the model does not answer. Readings go in the bulk lane, and alerts also go in the critical lane.

Inside an agent framework: [`examples/ai-sdk`](https://github.com/ptums/burrowmq/tree/main/examples/ai-sdk) at the repo root gives a Vercel AI SDK agent a `sendToCloud` tool backed by Burrow, with the model on the device (Ollama). [`examples/mastra`](https://github.com/ptums/burrowmq/tree/main/examples/mastra) does the same in a Mastra agent, and [`examples/openai-agents`](https://github.com/ptums/burrowmq/tree/main/examples/openai-agents) in an OpenAI Agents SDK agent.

## API

### `Burrow.connect(options)`

| Option | Default | What it does |
| --- | --- | --- |
| `site` | (required) | The name of this device, for example `"store042"`. Letters, digits, `-` and `_` |
| `url` | `BURROW_URL`, or `nats://localhost:4222` | The NATS server on the device |
| `setup` | `true` | Create the 2 lanes on the device if they are missing. It never changes lanes that exist |
| `bulkMaxBytes` | 5 GB | Disk cap for the bulk lane, set when the lane is made. When it is full, the oldest bulk messages are dropped. The critical lane has no cap and is never dropped. `0` means no cap |

### `burrow.send(lane, topic, data, options?)`

| Argument | What it is |
| --- | --- |
| `lane` | `"critical"` (orders, alerts) or `"bulk"` (logs, readings, photos). Critical is always sent first |
| `topic` | The rest of the subject, for example `"orders.new"`. The message goes to `site.<site>.<lane>.<topic>` |
| `data` | Any JSON value |
| `options.id` | Your own message ID. Give the same ID on a retry, and only 1 copy is kept (for 24 hours) |

Returns `{ id, seq, duplicate }`.

### `burrow.close()`

Sends anything still in flight to the device, then closes the connection.

## Disk use on the device

A message stays on the device only until the hub confirms it. The lanes use work-queue retention: once burrow-sync forwards a message and the hub acks it, it leaves the device disk. A waiting message takes about 370 bytes of disk for 200 bytes of data. A long outage fills at most `bulkMaxBytes` of bulk, plus the critical backlog.

## Upgrading from 0.4.0 or older

SDK 0.4.0 and older gave burrow-sync the same bookmark name on every device: the `sync` consumer. An ack is a NATS message whose subject holds the lane, the consumer name and a message number. If 2 devices share a hub and the link does not block acks, an ack from 1 device can reach the other. There it matches the same message number and deletes that message before it is sent. A load test with 50 devices lost 320 of 133,000 messages this way.

SDK 0.5.0 names the consumer `sync-<site>`, so an ack from another device never matches. New lanes get the new name. `connect()` never changes existing lanes. Instead it logs a warning that names the lanes that still use `sync`.

To fix a device:

1. Update burrow-sync to the version from this release. It finds `sync-<site>` by itself, and it picks up a renamed consumer within about 10 seconds, with no restart. An older burrow-sync stops sending once the consumer is renamed, and the messages wait on the device until you update it.
2. Run `migrateLanes()` once (the code is in the next section). It deletes `sync` and adds `sync-<site>` at the oldest message still in the lane. It needs no hub link. A message burrow-sync took but the hub had not confirmed is sent again, and the hub drops the repeat by its ID.

Until a device is fixed, block acks on its hub link: add `deny_exports: ["$JS.ACK.>"], deny_imports: ["$JS.ACK.>"]` to the remote in its leaf config. A per-device login that can only send `ingest.<site>.>` and receive `_INBOX.>` also blocks them.

## Upgrading from 0.1.2 or older

SDK 0.1.2 and older made the lanes with `limits` retention. Those lanes keep every message they have ever sent, so the device disk only grows (about 640 MB a day at 20 messages a second) until sends fail. NATS can't change retention on a lane that exists, and `connect()` never changes existing lanes. Instead it logs a warning that names the old lanes.

To fix a device, run `migrateLanes()` once, with burrow-sync running and the hub reachable:

```js
import { connect } from "nats";
import { migrateLanes } from "@burrowmq/sdk";

const nc = await connect({ servers: "nats://localhost:4222" });
console.log(await migrateLanes(await nc.jetstreamManager(), "device01")); // [ "CRITICAL", "BULK" ]
await nc.close();
```

For each old lane it does 3 things:

1. Stops new messages from entering the lane. While it waits, `send()` to that lane throws, so retry it with the same `id`.
2. Waits until burrow-sync has sent and the hub has confirmed every message in the lane. The default wait is 10 minutes (`timeoutMs`).
3. Deletes the lane and makes it again with work-queue retention, the bulk cap and burrow-sync's `sync-<site>` consumer.

If a lane still has messages waiting when time runs out, `migrateLanes()` puts the lane back as it was and throws. It never deletes a lane with messages waiting. The same call also renames a `sync` consumer, so 1 run fixes a device from any older version. Running it twice is safe. A running burrow-sync carries on with the new lanes, with no restart.

## Changes

- **0.5.0.** burrow-sync's consumer is named `sync-<site>`, so 1 device's acks can't delete another device's messages. `migrateLanes()` renames the old `sync` consumer, and `connect()` warns about lanes that still have it. Needs the burrow-sync from this release, which finds the consumer by itself (`BURROW_CONSUMER` still overrides it).
- **0.4.0.** `up --hub <address> --creds <file>` links the device store to your own hub (`--ca <file>` for your own CA). The result shows `hub: { url, connected }`, and changing the hub keeps the waiting messages.
- **0.3.0.** `npx @burrowmq/sdk up`, `status` and `down`: the device store in Docker in 1 command.
- **0.2.0.** Lanes use work-queue retention, so a message leaves the device disk once the hub confirms it (it was kept forever before). The bulk lane is capped at 5 GB by default (`bulkMaxBytes`), and the oldest bulk is dropped first. New: `migrateLanes()` for lanes made by 0.1.2 or older, and a warning when such lanes are found.

## How the device reaches the cloud

The SDK only talks to the device. A NATS leaf node and burrow-sync carry the messages to the hub at `hub.burrowmq.com` over TLS, with a per-device login. Design partners get their hub login and the sync setup from us.

## License

Apache 2.0. See `LICENSE`.
