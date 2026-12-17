import type { AddressInfo } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

process.env.NIGHTOPS_NO_AUTO_START = "1";

const { config } = await import("./infra/config.js");
const { createApp } = await import("./server.js");
const { resumeDurableOmegaRuns } = await import("./agents/omega-planner.js");
const { createLocalOvernightApi, runOvernight } = await import("./agents/overnight-runner.js");

const abort = new AbortController();
process.once("SIGINT", () => abort.abort());
process.once("SIGTERM", () => abort.abort());

await resumeDurableOmegaRuns();
const server = createApp();
await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, config.host, () => resolve());
});
const address = server.address() as AddressInfo;
const baseUrl = `http://${config.host}:${address.port}`;
await mkdir(config.dataDir, { recursive: true });
await writeFile(resolve(config.dataDir, "overnight-dashboard-url.txt"), `${baseUrl}\n`, { mode: 0o600 });
console.log(`NightOps unattended dashboard: ${baseUrl}`);

try {
  const state = await runOvernight({
    dataDir: config.dataDir,
    durationMs: Number(process.env.NIGHTOPS_DURATION_MS || 21_600_000),
    intervalMs: Number(process.env.NIGHTOPS_INTERVAL_MS || 600_000),
    maxRepairsPerCycle: Number(process.env.NIGHTOPS_MAX_REPAIRS_PER_CYCLE || 1),
    api: createLocalOvernightApi(baseUrl),
    signal: abort.signal
  });
  console.log(`NightOps unattended run ${state.id}: ${state.status}; cycles=${state.cycleCount}`);
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
