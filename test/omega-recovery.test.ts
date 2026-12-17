import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DurableRunController, DurableRunWorker, FileDurableRunStore } from "@future-agi/omega-core";

let temp = "";
afterEach(async () => { if (temp) await rm(temp, { recursive: true, force: true }); });

describe("Omega durable crash recovery", () => {
  it("reclaims a stale running job after a simulated process restart", async () => {
    temp = await mkdtemp(join(tmpdir(), "nightops-omega-recovery-"));
    const storePath = join(temp, "runs.jsonl");
    let runtimeCalls = 0;
    const runtime = {
      journalDisabled: true,
      tools: new Map(),
      run: async () => {
        runtimeCalls += 1;
        return { id: "runtime-result", traceId: "trace-recovered", output: { content: "recovered successfully" }, toolResults: [], learningItems: [], memoriesWritten: [], guardrails: [] };
      }
    } as never;
    const agent = { id: "recovery-agent", name: "Recovery Test", model: "mock", instructions: "test", tools: [], temperature: 0 };
    const firstStore = new FileDurableRunStore(storePath);
    const firstController = new DurableRunController({ runtime, store: firstStore, heartbeatIntervalMs: 10 });
    const submitted = await firstController.submit(agent as never, { input: "resume this durable job" });
    const abandoned = await firstController.claim(submitted.id);
    expect(abandoned.status).toBe("running");

    // Simulate the original worker process disappearing after it claimed the job.
    await new Promise((resolve) => setTimeout(resolve, 90));

    const restartedStore = new FileDurableRunStore(storePath);
    const restartedController = new DurableRunController({ runtime, store: restartedStore, heartbeatIntervalMs: 10 });
    const worker = new DurableRunWorker({ controller: restartedController, workerId: "restarted-worker", pollIntervalMs: 50, recoverStaleAfterMs: 50 });
    const recovered = await worker.runOnce();
    expect(recovered?.id).toBe(submitted.id);
    expect(recovered?.status).toBe("succeeded");
    expect(runtimeCalls).toBe(1);
    expect((await restartedStore.get(submitted.id))?.output).toMatchObject({ output: { content: "recovered successfully" } });
  });
});
