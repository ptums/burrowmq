// Runs the Burrow tool inside a real Mastra agent loop, with a scripted model instead of an LLM.
// Needs the device store: npx @burrowmq/sdk up
// Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { Burrow } from "@burrowmq/sdk";
import { Agent } from "@mastra/core/agent";
import { MockLanguageModelV4 } from "ai/test";
import { burrowTool } from "./burrow-tool.ts";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

// The scripted model asks for the same alert twice, then 1 reading, then stops.
function scriptedModel(alertId: string) {
  const alert = JSON.stringify({ lane: "critical", topic: "alerts.temp", data: { sensor: "pump-2", celsius: 91 }, id: alertId });
  const reading = JSON.stringify({ lane: "bulk", topic: "readings.temp", data: { sensor: "pump-2", celsius: 91 } });
  return new MockLanguageModelV4({
    doGenerate: [
      {
        content: [
          { type: "tool-call", toolCallId: "call-1", toolName: "sendToCloud", input: alert },
          { type: "tool-call", toolCallId: "call-2", toolName: "sendToCloud", input: alert },
          { type: "tool-call", toolCallId: "call-3", toolName: "sendToCloud", input: reading },
        ],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage,
        warnings: [],
      },
      {
        content: [{ type: "text", text: "Sent 1 alert and 1 reading." }],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      },
    ],
  });
}

test("the agent saves messages through Burrow, and a repeated alert is kept once", async () => {
  const burrow = await Burrow.connect({ site: process.env.SITE ?? "device01" });
  try {
    const alertId = `mastra-test-${Date.now()}`;
    const agent = new Agent({
      id: "test-agent",
      name: "Test agent",
      instructions: "Send the readings.",
      model: scriptedModel(alertId),
      tools: { sendToCloud: burrowTool(burrow) },
    });
    const result = await agent.generate("Readings: pump-2 at 91 C", { maxSteps: 4 });
    const outputs = result.toolResults.map((r) => r.payload.result as { saved: boolean; duplicate?: boolean; id?: string });

    assert.equal(outputs.length, 3);
    for (const out of outputs) {
      assert.equal(out.saved, true);
    }
    const alerts = outputs.filter((o) => o.id === alertId);
    assert.deepEqual(alerts.map((a) => a.duplicate).sort(), [false, true]);
    assert.equal(result.text, "Sent 1 alert and 1 reading.");
  } finally {
    await burrow.close();
  }
});
