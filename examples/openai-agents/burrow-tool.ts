// A Burrow tool for the OpenAI Agents SDK (JavaScript). The agent calls it to send a message to the cloud.
// The message is saved on the device's disk first, so it is kept when the network is down.
import { createHash } from "node:crypto";
import { tool } from "@openai/agents";
import { z } from "zod";
import type { Burrow } from "@burrowmq/sdk";

// With no id, a critical message gets an id made from its topic and data.
// The same alert sent twice in 24 hours is then kept once. Pass your own id if a repeat must count.
function contentId(topic: string, data: unknown): string {
  const hash = createHash("sha256").update(topic).update(JSON.stringify(data)).digest("hex");
  return `auto-${hash.slice(0, 24)}`;
}

export function burrowTool(burrow: Burrow) {
  return tool({
    name: "sendToCloud",
    description:
      "Send a message to the cloud. It is saved on this device first and sent when the network is up, " +
      "so it is safe to call while offline. Use lane 'critical' for alerts and orders, 'bulk' for logs and readings.",
    // Strict mode (the SDK default) needs a fixed schema, so `data` is a JSON object encoded as a string,
    // and `id` is null when the model has none.
    parameters: z.object({
      lane: z.enum(["critical", "bulk"]),
      topic: z
        .string()
        .regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/)
        .describe("Dot-separated name, for example 'alerts.temp' or 'readings.cpu'"),
      data: z.string().describe('The message as a JSON object encoded as a string, for example "{\\"celsius\\":91}"'),
      id: z.string().nullable().describe("A stable id, or null. A retry with the same id is kept once"),
    }),
    execute: async ({ lane, topic, data: dataText, id }) => {
      let data: unknown;
      try {
        data = JSON.parse(dataText);
      } catch {
        return { saved: false, error: "data is not valid JSON. Send a JSON object encoded as a string." };
      }
      if (data === null || typeof data !== "object" || Array.isArray(data)) {
        return { saved: false, error: "data must be a JSON object." };
      }
      let messageId = id ?? undefined;
      if (messageId === undefined && lane === "critical") {
        messageId = contentId(topic, data);
      }
      try {
        const result = await burrow.send(lane, topic, data, messageId === undefined ? undefined : { id: messageId });
        return {
          saved: true,
          id: result.id,
          duplicate: result.duplicate,
          note: "Saved on this device. It reaches the cloud when the link is up and burrow-sync runs.",
        };
      } catch (err) {
        // send() throws only when the device store did not save the message.
        return { saved: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  });
}
