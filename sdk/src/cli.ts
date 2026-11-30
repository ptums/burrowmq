#!/usr/bin/env node
// The burrow CLI. One command takes a machine from nothing to a saved message:
//
//   npx @burrowmq/sdk up      start the device store, make the lanes, save a test message
//   npx @burrowmq/sdk status  show the lanes and how many messages wait to sync
//   npx @burrowmq/sdk down    stop the device store (the messages stay on disk)
//
// Everything runs on this machine. No account, no key and no internet link to the hub are needed.
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connect, type NatsConnection } from "nats";
import { Burrow } from "./index.js";

const run = promisify(execFile);

export const CONTAINER = "burrow-device";
export const IMAGE = "nats:2.11";
const LANE_STREAMS = ["CRITICAL", "BULK"];

export interface Args {
  command: "up" | "status" | "down" | "help";
  site: string;
  port: number;
  json: boolean;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { command: "help", site: "device01", port: 4222, json: false };
  const rest = [...argv];
  const first = rest[0];
  if (first === "up" || first === "status" || first === "down" || first === "help") {
    args.command = first;
    rest.shift();
  } else if (first !== undefined && !first.startsWith("-")) {
    throw new Error(`Unknown command "${first}". Use: up, status, down or help.`);
  }
  while (rest.length > 0) {
    const flag = rest.shift();
    if (flag === "--json") {
      args.json = true;
    } else if (flag === "--site") {
      args.site = need(flag, rest.shift());
    } else if (flag === "--port") {
      args.port = Number(need(flag, rest.shift()));
      if (!Number.isInteger(args.port) || args.port < 1 || args.port > 65535) {
        throw new Error(`--port must be a whole number from 1 to 65535.`);
      }
    } else if (flag === "-h" || flag === "--help") {
      args.command = "help";
    } else {
      throw new Error(`Unknown option "${flag}".`);
    }
  }
  if (!/^[A-Za-z0-9_-]+$/.test(args.site)) {
    throw new Error(`--site may use only letters, digits, "-" and "_" (got "${args.site}").`);
  }
  return args;
}

function need(flag: string, value: string | undefined): string {
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${flag} needs a value.`);
  }
  return value;
}

// The text an agent (or a human) reads after a good "up". Facts only (D-9).
export function nextSteps(site: string, url: string): string[] {
  return [
    `npm install @burrowmq/sdk`,
    ``,
    `import { Burrow } from "@burrowmq/sdk";`,
    `const burrow = await Burrow.connect({ site: "${site}", url: "${url}" });`,
    `await burrow.send("critical", "orders.new", { order: 42 }, { id: "order-42" });`,
    `await burrow.close();`,
  ];
}

export const LIMITS = [
  "Messages are saved on this machine only. Moving them to the cloud is the job of burrow-sync,",
  "which needs hub access. Hub access is set up by hand today (no self-serve keys yet).",
  "Local use is free. The cloud hub has a free tier (1 GB) and paid tiers above it,",
  "never charged without a human at a checkout page: https://burrowmq.com/pricing.json",
];

async function tryConnect(url: string): Promise<NatsConnection | null> {
  try {
    return await connect({ servers: url, timeout: 1000, maxReconnectAttempts: 0 });
  } catch {
    return null;
  }
}

async function hasJetStream(nc: NatsConnection): Promise<boolean> {
  try {
    await (await nc.jetstreamManager()).getAccountInfo();
    return true;
  } catch {
    return false;
  }
}

async function docker(...args: string[]): Promise<string> {
  const { stdout } = await run("docker", args);
  return stdout.trim();
}

// Returns "running", "stopped" or "missing" for the burrow-device container.
async function containerState(): Promise<"running" | "stopped" | "missing"> {
  try {
    const running = await docker("inspect", "-f", "{{.State.Running}}", CONTAINER);
    return running === "true" ? "running" : "stopped";
  } catch {
    return "missing";
  }
}

async function dockerReady(): Promise<boolean> {
  try {
    await docker("version", "--format", "{{.Server.Version}}");
    return true;
  } catch {
    return false;
  }
}

async function waitForJetStream(url: string, timeoutMs: number): Promise<NatsConnection> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const nc = await tryConnect(url);
    if (nc && (await hasJetStream(nc))) {
      return nc;
    }
    if (nc) {
      await nc.close();
    }
    if (Date.now() > deadline) {
      throw new Error(`The device store did not answer at ${url} within ${timeoutMs / 1000} s.`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

class CliError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly fix: string,
  ) {
    super(message);
  }
}

// Find a NATS server with JetStream on the port, or start one in Docker.
// Returns how the store was found: "existing" (already running), "started" or "created".
async function ensureStore(url: string, port: number): Promise<"existing" | "started" | "created"> {
  const nc = await tryConnect(url);
  if (nc) {
    const js = await hasJetStream(nc);
    await nc.close();
    if (js) {
      return "existing";
    }
    throw new CliError(
      `A NATS server answers at ${url}, but JetStream is off, so it cannot save messages to disk.`,
      "jetstream_off",
      `Restart that server with JetStream on (nats-server -js -sd <dir>), or run "up --port <other port>".`,
    );
  }
  if (!(await dockerReady())) {
    throw new CliError(
      `No device store at ${url}, and Docker is not running, so burrow cannot start one.`,
      "no_docker",
      `Start Docker and run this again. Or run a NATS server yourself: nats-server -js -sd ./burrow-data -p ${port}`,
    );
  }
  const state = await containerState();
  if (state === "running") {
    // Running but not answering on this port: most likely it was started on another port.
    throw new CliError(
      `The "${CONTAINER}" container is running, but nothing answers at ${url}.`,
      "port_mismatch",
      `Run "status --port <its port>", or "down" and then "up" again.`,
    );
  }
  if (state === "stopped") {
    await docker("start", CONTAINER);
    return "started";
  }
  await docker(
    "run", "-d", "--name", CONTAINER, "--restart", "unless-stopped",
    "-p", `127.0.0.1:${port}:4222`, "-v", `${CONTAINER}:/data`,
    IMAGE, "-js", "-sd", "/data",
  );
  return "created";
}

interface LaneCount {
  lane: string;
  waiting: number;
  bytes: number;
}

async function laneCounts(nc: NatsConnection): Promise<LaneCount[]> {
  const jsm = await nc.jetstreamManager();
  const out: LaneCount[] = [];
  for (const name of LANE_STREAMS) {
    try {
      const info = await jsm.streams.info(name);
      out.push({ lane: name.toLowerCase(), waiting: info.state.messages, bytes: info.state.bytes });
    } catch {
      // The lane does not exist yet. "up" makes it.
    }
  }
  return out;
}

async function up(args: Args, url: string): Promise<Record<string, unknown>> {
  const started = Date.now();
  const store = await ensureStore(url, args.port);
  const nc = await waitForJetStream(url, 30_000);
  try {
    // The lanes belong to 1 site. A store made for another site has no lane for this one.
    const info = await (await nc.jetstreamManager()).streams.info("CRITICAL");
    const owner = info.config.subjects?.[0]?.split(".")[1];
    if (owner && owner !== args.site) {
      throw new CliError(
        `This device store already belongs to site "${owner}", so it has no lanes for "${args.site}".`,
        "site_mismatch",
        `Run "up --site ${owner}", or give "${args.site}" its own store: "up --site ${args.site} --port <other port>" with your own NATS server.`,
      );
    }
  } catch (err) {
    if (err instanceof CliError) {
      await nc.close();
      throw err;
    }
    // No CRITICAL lane yet: Burrow.connect() below makes it.
  }
  await nc.close();

  const burrow = await Burrow.connect({ site: args.site, url });
  let saved;
  try {
    // A fixed ID, so running "up" again keeps 1 copy (duplicate: true).
    saved = await burrow.send(
      "critical",
      "burrow.hello",
      { text: "first message from burrow up", at: new Date().toISOString() },
      { id: `burrow-hello-${args.site}` },
    );
  } finally {
    await burrow.close();
  }

  const check = await waitForJetStream(url, 5_000);
  const lanes = await laneCounts(check);
  await check.close();

  return {
    ok: true,
    store,
    url,
    site: args.site,
    container: store === "existing" ? null : CONTAINER,
    lanes,
    message: {
      lane: "critical",
      subject: `site.${args.site}.critical.burrow.hello`,
      ...saved,
    },
    seconds: Math.round((Date.now() - started) / 100) / 10,
    next: nextSteps(args.site, url),
    limits: LIMITS,
  };
}

async function status(url: string): Promise<Record<string, unknown>> {
  const nc = await tryConnect(url);
  if (!nc) {
    throw new CliError(`No device store answers at ${url}.`, "no_store", `Run "up" to start one.`);
  }
  try {
    if (!(await hasJetStream(nc))) {
      throw new CliError(`The NATS server at ${url} has JetStream off.`, "jetstream_off", `Run "up" on another port.`);
    }
    return { ok: true, url, lanes: await laneCounts(nc) };
  } finally {
    await nc.close();
  }
}

async function down(): Promise<Record<string, unknown>> {
  if (!(await dockerReady())) {
    throw new CliError(`Docker is not running.`, "no_docker", `Nothing to stop from here.`);
  }
  const state = await containerState();
  if (state === "running") {
    await docker("stop", CONTAINER);
  }
  return {
    ok: true,
    container: CONTAINER,
    was: state,
    note: `Messages stay on the "${CONTAINER}" Docker volume. Run "up" to start again.`,
  };
}

const HELP = `burrow: offline-first messaging for agents and edge devices

Usage:
  npx @burrowmq/sdk up      Start the device store, make the lanes, save a test message
  npx @burrowmq/sdk status  Show the lanes and how many messages wait to sync
  npx @burrowmq/sdk down    Stop the device store (messages stay on disk)

Options:
  --site <name>   This device's name (default: device01)
  --port <n>      The device store's port (default: 4222)
  --json          Print 1 JSON object, for agents and scripts

"up" needs Docker, or a NATS server with JetStream already on the port.
Docs: https://github.com/ptums/burrowmq/blob/main/AGENTS.md`;

function printHuman(command: string, result: Record<string, unknown>): void {
  if (command === "up") {
    const msg = result.message as { subject: string; seq: number; duplicate: boolean };
    const how = { existing: "found running", started: "restarted", created: "started in Docker" }[result.store as string];
    console.log(`Burrow is up in ${result.seconds} s.`);
    console.log(`  Device store: ${result.url} (${how})`);
    console.log(`  Lanes:        critical, bulk`);
    console.log(`  Saved:        ${msg.subject} (seq ${msg.seq}${msg.duplicate ? ", already saved before: kept once" : ""})`);
    console.log(``);
    console.log(`Next, send from your code:`);
    for (const line of result.next as string[]) {
      console.log(`  ${line}`);
    }
    console.log(``);
    for (const line of result.limits as string[]) {
      console.log(line);
    }
    return;
  }
  if (command === "status") {
    console.log(`Device store: ${result.url}`);
    const lanes = result.lanes as LaneCount[];
    if (lanes.length === 0) {
      console.log(`  No lanes yet. Run "up".`);
    }
    for (const l of lanes) {
      console.log(`  ${l.lane.padEnd(8)} ${l.waiting} waiting to sync (${l.bytes} bytes)`);
    }
    return;
  }
  console.log(`${CONTAINER}: ${result.was === "running" ? "stopped" : `was ${result.was}, nothing to stop`}.`);
  console.log(result.note);
}

export async function main(argv: string[]): Promise<number> {
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`${(err as Error).message}\n\n${HELP}`);
    return 2;
  }
  if (args.command === "help") {
    console.log(HELP);
    return 0;
  }
  const url = `nats://127.0.0.1:${args.port}`;
  try {
    let result: Record<string, unknown>;
    if (args.command === "up") {
      result = await up(args, url);
    } else if (args.command === "status") {
      result = await status(url);
    } else {
      result = await down();
    }
    if (args.json) {
      console.log(JSON.stringify(result));
    } else {
      printHuman(args.command, result);
    }
    return 0;
  } catch (err) {
    const e = err as Error;
    const code = err instanceof CliError ? err.code : "error";
    const fix = err instanceof CliError ? err.fix : undefined;
    if (args.json) {
      console.log(JSON.stringify({ ok: false, error: code, message: e.message, fix }));
    } else {
      console.error(`burrow ${args.command} failed: ${e.message}`);
      if (fix) {
        console.error(`Fix: ${fix}`);
      }
    }
    return 1;
  }
}

// Run only when called as a program, not when a test imports this file.
function calledAsProgram(): boolean {
  try {
    return realpathSync(process.argv[1] ?? "") === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}
if (calledAsProgram()) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
