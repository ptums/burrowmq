# Burrow in a Mastra agent

An agent built with [Mastra](https://mastra.ai) that keeps working when the network is down. The model runs on the device with Ollama, and the agent sends every message through Burrow. Each message is saved on the device's disk first and goes to the cloud when the link is up.

## Run it (Node 22.13 or newer, Docker, Ollama)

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

`npm test` runs the same tool in a real Mastra agent loop with a scripted model, so it needs the device store but no model.

## The part to copy

`burrow-tool.ts` is 1 Mastra tool, `sendToCloud`, made with `createTool`. It has 4 inputs: `lane`, `topic`, `data` and an optional `id`.

```ts
import { Burrow } from "@burrowmq/sdk";
import { Agent } from "@mastra/core/agent";
import { burrowTool } from "./burrow-tool.ts";

const burrow = await Burrow.connect({ site: "device01" });
const agent = new Agent({ id: "field-agent", name: "Field agent", instructions, model, tools: { sendToCloud: burrowTool(burrow) } });
```

The model here is an AI SDK provider model (`@ai-sdk/openai-compatible` pointed at Ollama). A Mastra model string such as `"openai/..."` works too, but then the agent needs the internet to think.

What the tool returns to the model:

- `{ saved: true, id, duplicate }` when the message is on the device's disk. It does not mean the message reached the cloud yet.
- `{ saved: false, error }` when the device store did not save it. The model can retry or tell the user.

A `critical` message with no `id` gets an id made from its topic and data, so the same alert sent twice in 24 hours is kept once. Pass your own `id` when a repeat must count as a new message.

## What this example does not do

- It does not move messages to the cloud. That is the job of burrow-sync, which needs hub access. Hub access is set up by hand today.
- It does not save the agent's own memory or task state. Mastra memory is a separate feature, and this example does not use it.
- On a Mac with no GPU, qwen3:8b took about 90 seconds for this run. A smaller model is faster.

The same tool for the Vercel AI SDK: [`../ai-sdk`](../ai-sdk). More: [AGENTS.md](../../AGENTS.md) · [burrowmq.com](https://burrowmq.com)
