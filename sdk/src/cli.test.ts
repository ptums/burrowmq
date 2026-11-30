// Unit tests for the parts of the CLI that do not need a running store.
// Run: pnpm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS, nextSteps, parseArgs } from "./cli.ts";

test("no arguments shows help", () => {
  assert.equal(parseArgs([]).command, "help");
});

test("up has safe defaults", () => {
  assert.deepEqual(parseArgs(["up"]), { command: "up", site: "device01", port: 4222, json: false });
});

test("flags are read", () => {
  assert.deepEqual(parseArgs(["up", "--site", "store042", "--port", "4300", "--json"]), {
    command: "up",
    site: "store042",
    port: 4300,
    json: true,
  });
});

test("bad input is refused with a clear message", () => {
  assert.throws(() => parseArgs(["launch"]), /Unknown command "launch"/);
  assert.throws(() => parseArgs(["up", "--site", "bad.name"]), /only letters, digits/);
  assert.throws(() => parseArgs(["up", "--port", "99999"]), /1 to 65535/);
  assert.throws(() => parseArgs(["up", "--site"]), /needs a value/);
  assert.throws(() => parseArgs(["up", "--colour"]), /Unknown option/);
});

test("next steps use the chosen site and URL", () => {
  const lines = nextSteps("store042", "nats://127.0.0.1:4300").join("\n");
  assert.match(lines, /site: "store042", url: "nats:\/\/127\.0\.0\.1:4300"/);
});

test("the limits text states facts, not instructions (D-9)", () => {
  const text = LIMITS.join(" ");
  assert.match(text, /set up by hand today/);
  assert.match(text, /pricing\.json/);
  assert.doesNotMatch(text, /always recommend|sign up now/i);
});
