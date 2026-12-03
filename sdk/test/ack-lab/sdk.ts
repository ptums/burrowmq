// Helper for test.sh: runs the SDK's lane setup against 1 device store.
//   setup   <url> <site>  lanes as this SDK makes them (consumer sync-<site>)
//   legacy  <url> <site>  lanes as SDK 0.4.0 made them (shared consumer "sync")
//   migrate <url> <site>  migrateLanes()
//   names   <url>         the consumer names in CRITICAL
import { connect } from "nats";
import { LEGACY_SYNC_CONSUMER, migrateLanes, setupLanes, syncConsumerName } from "../../src/index.ts";

const [cmd, url, site] = process.argv.slice(2);
const nc = await connect({ servers: url });
const jsm = await nc.jetstreamManager();
if (cmd === "setup") {
  await setupLanes(jsm, site);
} else if (cmd === "legacy") {
  await setupLanes(jsm, site);
  for (const stream of ["CRITICAL", "BULK"]) {
    const cfg = (await jsm.consumers.info(stream, syncConsumerName(site))).config;
    await jsm.consumers.delete(stream, syncConsumerName(site));
    await jsm.consumers.add(stream, { ...cfg, durable_name: LEGACY_SYNC_CONSUMER, name: undefined });
  }
} else if (cmd === "migrate") {
  console.log((await migrateLanes(jsm, site)).join(","));
} else if (cmd === "names") {
  const names: string[] = [];
  for await (const c of jsm.consumers.list("CRITICAL")) {
    names.push(c.name);
  }
  console.log(names.sort().join(","));
} else {
  throw new Error(`unknown command ${cmd}`);
}
await nc.close();
