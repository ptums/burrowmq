# Burrow in a Vercel AI SDK agent

An agent built with the [Vercel AI SDK](https://ai-sdk.dev) (v7) that keeps working when the network is down. The model runs on the device with Ollama, and the agent sends every message through Burrow. Each message is saved on the device's disk first and goes to the cloud when the link is up.

## Run it (Node 18 or newer, Docker, Ollama)

```bash
npx @burrowmq/sdk up      # the device store, on 127.0.0.1:4222
ollama pull qwen3:8b      # or set MODEL to a model you have
npm install
npm start
```

The agent gets 2 sample readings. It sends both to the `bulk` lane and an alert for the hot one to the `critical` lane. Then:

```bash
npx @burrowmq/sdk status  # shows the messages waiting to sync
```

`npm test` runs the same tool in a real agent loop with a scripted model, so it needs the device store but no model.

## The part to copy

`burrow-tool.ts` is 1 AI SDK tool, `sendToCloud`, with 4 inputs: `lane`, `topic`, `data` and an optional `id`.

```ts
import { Burrow } from "@burrowmq/sdk";
import { ToolLoopAgent } from "ai";
import { burrowTool } from "./burrow-tool.ts";

const burrow = await Burrow.connect({ site: "device01" });
const agent = new ToolLoopAgent({ model, tools: { sendToCloud: burrowTool(burrow) } });
```

What the tool returns to the model:

- `{ saved: true, id, duplicate }` when the message is on the device's disk. It does not mean the message reached the cloud yet.
- `{ saved: false, error }` when the device store did not save it. The model can retry or tell the user.

A `critical` message with no `id` gets an id made from its topic and data, so the same alert sent twice in 24 hours is kept once. Pass your own `id` when a repeat must count as a new message.

## What this example does not do

- It does not move messages to the cloud. That is the job of burrow-sync, which needs hub access. Hub access is set up by hand today.
- It does not save the agent's own memory or task state. Only the messages it sends are kept.
- On a Mac with no GPU, qwen3:8b took about 80 seconds for this run. A smaller model is faster.

More: [AGENTS.md](../../AGENTS.md) · [SDK README](../../sdk/README.md) · [burrowmq.com](https://burrowmq.com)
