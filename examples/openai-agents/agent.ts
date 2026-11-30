// A small field agent built with the OpenAI Agents SDK (JavaScript). The model runs on the device
// (Ollama, through its OpenAI-compatible API), and every message goes through Burrow,
// so the agent works with no internet at all.
//
// 1. npx @burrowmq/sdk up        (the device store)
// 2. ollama pull qwen3:8b        (or set MODEL to a model you have)
// 3. npm start
import { Agent, OpenAIChatCompletionsModel, run, setTracingDisabled } from "@openai/agents";
import { Burrow } from "@burrowmq/sdk";
import OpenAI from "openai";
import { burrowTool } from "./burrow-tool.ts";

// Tracing sends run data to OpenAI by default. Turn it off: this agent works offline.
setTracingDisabled(true);

const ollama = new OpenAI({
  baseURL: process.env.OLLAMA_URL ?? "http://127.0.0.1:11434/v1",
  apiKey: "ollama", // Ollama ignores the key, but the client needs one
});

const burrow = await Burrow.connect({ site: process.env.SITE ?? "device01" });

const agent = new Agent({
  name: "Field agent",
  instructions:
    "You watch the sensors on a field device. Send every reading to the bulk lane on topic 'readings.temp'. " +
    "If a temperature is above 85 C, also send an alert to the critical lane on topic 'alerts.temp'. " +
    "Use the sendToCloud tool for every message. When you are done, say what you sent in 1 line.",
  model: new OpenAIChatCompletionsModel(ollama, process.env.MODEL ?? "qwen3:8b"),
  tools: [burrowTool(burrow)],
});

// Sample readings. On a real device these come from the sensors.
const readings = [
  { sensor: "pump-1", celsius: 61, at: "2026-11-30T14:00:00Z" },
  { sensor: "pump-2", celsius: 91, at: "2026-11-30T14:00:00Z" },
];

try {
  const result = await run(agent, `Readings: ${JSON.stringify(readings)}`, { maxTurns: 8 });
  for (const item of result.newItems) {
    if (item.type === "tool_call_item" && item.rawItem.type === "function_call") {
      console.log("tool call:", item.rawItem.arguments);
    }
  }
  console.log("agent:", result.finalOutput);
} finally {
  await burrow.close();
}
