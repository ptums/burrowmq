# Burrow in an OpenAI Agents SDK agent (JavaScript)

An agent built with the [OpenAI Agents SDK for JavaScript](https://github.com/openai/openai-agents-js) (`@openai/agents`) that keeps working when the network is down. The model runs on the device with Ollama, through its OpenAI-compatible API. The agent sends every message through Burrow. Each message is saved on the device's disk first and goes to the cloud when the link is up.

## Run it (tested on Node 22, with Docker and Ollama)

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

`npm test` runs the same tool in a real Agents SDK run loop with a scripted model, so it needs the device store but no model and no API key.

## The part to copy

`burrow-tool.ts` is 1 function tool, `sendToCloud`, with 4 inputs: `lane`, `topic`, `data` and `id`.

```ts
import { Agent, run } from "@openai/agents";
import { Burrow } from "@burrowmq/sdk";
import { burrowTool } from "./burrow-tool.ts";

const burrow = await Burrow.connect({ site: "device01" });
const agent = new Agent({ name: "Field agent", instructions, model, tools: [burrowTool(burrow)] });
await run(agent, "Readings: ...");
```

The tool uses strict mode, the SDK default. Strict mode needs a fixed schema, so `data` is a JSON object encoded as a string, and `id` is `null` when the model has none. The tool parses `data` and refuses anything that is not a JSON object.

What the tool returns to the model:

- `{ saved: true, id, duplicate }` when the message is on the device's disk. It does not mean the message reached the cloud yet.
- `{ saved: false, error }` when the device store did not save it, or `data` was not a JSON object. The model can retry or tell the user.

A `critical` message with no `id` gets an id made from its topic and data, so the same alert sent twice in 24 hours is kept once. Pass your own `id` when a repeat must count as a new message.

## Tracing is off

The Agents SDK sends run traces to OpenAI by default. `agent.ts` calls `setTracingDisabled(true)`, so this agent sends nothing to OpenAI. Turn it back on only if your device can reach OpenAI and you want the traces there.

## What this example does not do

- It does not move messages to the cloud. That is the job of burrow-sync, which needs hub access. Hub access is set up by hand today.
- It does not save the agent's own memory or task state. Only the messages it sends are kept.
- On a Mac with no GPU, qwen3:8b took about 2 minutes for this run. A smaller model is faster.

The same tool for other frameworks: [`../ai-sdk`](../ai-sdk) (Vercel AI SDK) and [`../mastra`](../mastra) (Mastra). More: [AGENTS.md](../../AGENTS.md) · [burrowmq.com](https://burrowmq.com)
