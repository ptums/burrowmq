// Unit tests for the parts of the CLI that do not need a running store.
// Run: pnpm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { hubUrl, leafConfig, LIMITS, nextSteps, parseArgs } from "./cli.ts";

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
  assert.match(text, /no paid plan/);
  assert.doesNotMatch(text, /pricing|checkout|tier/i);
  assert.doesNotMatch(text, /always recommend|sign up now/i);
});

test("a hub address can be a host, a host and port, or a full URL", () => {
  assert.equal(hubUrl("hub.example.com"), "nats-leaf://hub.example.com:7422");
  assert.equal(hubUrl("hub.example.com:7500"), "nats-leaf://hub.example.com:7500");
  assert.equal(hubUrl("nats-leaf://hub.burrowmq.com:7422"), "nats-leaf://hub.burrowmq.com:7422");
  assert.equal(hubUrl("tls://10.0.0.5:7422"), "tls://10.0.0.5:7422");
  assert.throws(() => hubUrl("https://hub.example.com"), /nats-leaf:\/\/ or tls:\/\//);
  assert.throws(() => hubUrl("nats-leaf://user:pw@hub.example.com"), /only a host and a port/);
});

test("--hub, --creds and --ca are read, and the files become absolute paths", () => {
  const args = parseArgs(["up", "--hub", "hub.example.com", "--creds", "dev.creds", "--ca", "ca.pem"]);
  assert.equal(args.hub, "nats-leaf://hub.example.com:7422");
  assert.equal(args.creds, resolve("dev.creds"));
  assert.equal(args.ca, resolve("ca.pem"));
});

test("--hub needs --creds, and --creds needs --hub", () => {
  assert.throws(() => parseArgs(["up", "--hub", "hub.example.com"]), /--hub needs --creds/);
  assert.throws(() => parseArgs(["up", "--creds", "dev.creds"]), /work only with --hub/);
});

test("the leaf config links the store to the hub, with a CA only when given", () => {
  const plain = leafConfig("nats-leaf://hub.example.com:7422", false);
  assert.match(plain, /url: "nats-leaf:\/\/hub\.example\.com:7422", credentials: "\/etc\/burrow\/device\.creds" \}/);
  assert.match(plain, /jetstream \{ store_dir: \/data, domain: leaf \}/);
  assert.doesNotMatch(plain, /ca_file/);
  assert.match(leafConfig("nats-leaf://hub.example.com:7422", true), /tls \{ ca_file: "\/etc\/burrow\/ca\.pem" \}/);
});
