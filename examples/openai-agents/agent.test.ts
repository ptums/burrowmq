// Runs the Burrow tool inside a real OpenAI Agents SDK run loop, with a scripted model instead of an LLM.
// Needs the device store: npx @burrowmq/sdk up
// Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { Burrow } from "@burrowmq/sdk";
import { Agent, run, setTracingDisabled, Usage } from "@openai/agents";
import type { Model, ModelResponse } from "@openai/agents";
import { burrowTool } from "./burrow-tool.ts";

setTracingDisabled(true);

// The scripted model asks for the same alert twice, then 1 reading, then stops.
class ScriptedModel implements Model {
  private turn = 0;
  private readonly turns: ModelResponse[];

  constructor(alertId: string) {
    const data = JSON.stringify({ sensor: "pump-2", celsius: 91 });
    const alert = JSON.stringify({ lane: "critical", topic: "alerts.temp", data, id: alertId });
    const reading = JSON.stringify({ lane: "bulk", topic: "readings.temp", data, id: null });
    this.turns = [
      {
        usage: new Usage(),
        output: [
          { type: "function_call", callId: "call-1", name: "sendToCloud", arguments: alert, status: "completed" },
          { type: "function_call", callId: "call-2", name: "sendToCloud", arguments: alert, status: "completed" },
          { type: "function_call", callId: "call-3", name: "sendToCloud", arguments: reading, status: "completed" },
        ],
      },
      {
        usage: new Usage(),
        output: [
          {
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "Sent 1 alert and 1 reading." }],
          },
        ],
      },
    ];
  }

  async getResponse(): Promise<ModelResponse> {
    const response = this.turns[this.turn];
    this.turn++;
    if (response === undefined) {
      throw new Error("The scripted model has no more turns");
    }
    return response;
  }

  getStreamedResponse(): AsyncIterable<never> {
    throw new Error("Streaming is not used in this test");
  }
}

test("the agent saves messages through Burrow, and a repeated alert is kept once", async () => {
  const burrow = await Burrow.connect({ site: process.env.SITE ?? "device01" });
  try {
    const alertId = `openai-agents-test-${Date.now()}`;
    const agent = new Agent({
      name: "Test agent",
      instructions: "Send the readings.",
      model: new ScriptedModel(alertId),
      tools: [burrowTool(burrow)],
    });
    const result = await run(agent, "Readings: pump-2 at 91 C", { maxTurns: 4 });
    const outputs = result.newItems
      .filter((item) => item.type === "tool_call_output_item")
      .map((item) => item.output as { saved: boolean; duplicate?: boolean; id?: string });

    assert.equal(outputs.length, 3);
    for (const out of outputs) {
      assert.equal(out.saved, true);
    }
    const alerts = outputs.filter((o) => o.id === alertId);
    assert.deepEqual(alerts.map((a) => a.duplicate).sort(), [false, true]);
    assert.equal(result.finalOutput, "Sent 1 alert and 1 reading.");
  } finally {
    await burrow.close();
  }
});
