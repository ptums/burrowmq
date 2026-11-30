// A small field agent built with the Vercel AI SDK. The model runs on the device (Ollama),
// and every message goes through Burrow, so the agent works with no internet at all.
//
// 1. npx @burrowmq/sdk up        (the device store)
// 2. ollama pull qwen3:8b        (or set MODEL to a model you have)
// 3. npm start
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Burrow } from "@burrowmq/sdk";
import { isStepCount, ToolLoopAgent } from "ai";
import { burrowTool } from "./burrow-tool.ts";

const ollama = createOpenAICompatible({
  name: "ollama",
  baseURL: process.env.OLLAMA_URL ?? "http://127.0.0.1:11434/v1",
});

const burrow = await Burrow.connect({ site: process.env.SITE ?? "device01" });

const agent = new ToolLoopAgent({
  model: ollama.chatModel(process.env.MODEL ?? "qwen3:8b"),
  instructions:
    "You watch the sensors on a field device. Send every reading to the bulk lane on topic 'readings.temp'. " +
    "If a temperature is above 85 C, also send an alert to the critical lane on topic 'alerts.temp'. " +
    "Use the sendToCloud tool for every message. When you are done, say what you sent in 1 line.",
  tools: { sendToCloud: burrowTool(burrow) },
  stopWhen: isStepCount(8),
});

// Sample readings. On a real device these come from the sensors.
const readings = [
  { sensor: "pump-1", celsius: 61, at: "2026-11-30T14:00:00Z" },
  { sensor: "pump-2", celsius: 91, at: "2026-11-30T14:00:00Z" },
];

try {
  const result = await agent.generate({ prompt: `Readings: ${JSON.stringify(readings)}` });
  for (const step of result.steps) {
    for (const call of step.toolCalls) {
      console.log("tool call:", JSON.stringify(call.input));
    }
  }
  console.log("agent:", result.text);
} finally {
  await burrow.close();
}
