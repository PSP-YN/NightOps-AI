import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../src/infra/config.js";
import type { ClassifiedIssue, SonarIssue } from "../src/domain/types.js";

const state = vi.hoisted(() => ({ content: "", recordId: "omega-test-run", runs: 0, input: "", storePath: "", runtimeOptions: {} as Record<string, unknown>, workerOptions: {} as Record<string, unknown> }));
vi.mock("@future-agi/omega-core", () => ({
  agent: (spec: unknown) => ({ spec }),
  createOllamaChatProvider: (options: unknown) => ({ id: "ollama:qwen3:4b", options }),
  ProviderRegistry: class { register() { return this; } },
  OmegaRuntime: class { constructor(options: Record<string, unknown>) { state.runtimeOptions = options; } },
  FileDurableRunStore: class { constructor(path: string) { state.storePath = path; } async get() { return { output: { content: state.content } }; } },
  DurableRunController: class { async submit(_spec: unknown, input: { input: string }) { state.input = input.input; return { id: state.recordId }; } },
  DurableRunWorker: class { constructor(options: Record<string, unknown>) { state.workerOptions = options; } async run() { state.runs += 1; return { workerId: "test-worker", dispatched: 0, idlePolls: 1, startedAt: "now", endedAt: "now", durationMs: 0, stoppedReason: "idle", runs: [] }; } }
}));
import { deterministicPlan, planWithOmega, resumeDurableOmegaRuns } from "../src/agents/omega-planner.js";

const issue: SonarIssue = { key: "k1", rule: "ts:S100", severity: "MINOR", type: "CODE_SMELL", message: "Test", component: "proj:src/a.ts", project: "proj" };
const safe: ClassifiedIssue = { issue, classification: "SAFE", score: 25, reasons: ["low risk"] };
const review: ClassifiedIssue = { ...safe, classification: "REVIEW" };
const blocked: ClassifiedIssue = { ...safe, classification: "BLOCKED" };
let oldDataDir = config.dataDir;
let temp = "";
beforeEach(async () => { temp = await mkdtemp(join(tmpdir(), "nightops-omega-")); oldDataDir = config.dataDir; config.dataDir = temp; state.content = '{"recommendation":"proceed","rationale":"All clear."}'; state.runs = 0; state.input = ""; });
afterEach(async () => { config.dataDir = oldDataDir; if (temp) await rm(temp, { recursive: true, force: true }); });

describe("deterministic Omega policy", () => {
  it("stops on blocked findings", () => expect(deterministicPlan([safe, blocked]).recommendation).toBe("stop"));
  it("routes review findings to human review", () => expect(deterministicPlan([safe, review]).recommendation).toBe("review"));
  it("proceeds only when all findings are safe", () => expect(deterministicPlan([safe]).recommendation).toBe("proceed"));
});

describe("durable Omega planning", () => {
  it("submits and runs one durable job, then accepts valid model output", async () => {
    const result = await planWithOmega([safe]);
    expect(result).toEqual({ result: { recommendation: "proceed", rationale: "All clear." }, runId: state.recordId });
    expect(state.runs).toBe(1);
    expect(state.storePath).toContain("omega-runs.jsonl");
    expect(JSON.parse(state.input).findings[0].classification).toBe("SAFE");
    expect(state.runtimeOptions.contextCapture).toBe("off");
    expect(state.workerOptions.idleTimeoutMs).toBe(250);
    expect(state.workerOptions.recoverStaleAfterMs).toBe(30000);
  });

  it("resumes pending durable work during startup recovery", async () => {
    const result = await resumeDurableOmegaRuns();
    expect(result.stoppedReason).toBe("idle");
    expect(state.runs).toBe(1);
    expect(state.workerOptions.recoverStaleAfterMs).toBe(30000);
  });

  it("uses deterministic review when the model incorrectly says proceed", async () => {
    state.content = '{"recommendation":"proceed","rationale":"Model overlooked risk."}';
    const result = await planWithOmega([review]);
    expect(result.result.recommendation).toBe("review");
  });

  it("always stops when a blocked finding exists, regardless of model output", async () => {
    const result = await planWithOmega([blocked]);
    expect(result.result.recommendation).toBe("stop");
  });

  it("falls back to deterministic policy for invalid or incomplete model output", async () => {
    state.content = "not-json";
    expect((await planWithOmega([safe])).result.recommendation).toBe("proceed");
    state.content = '{"recommendation":"unknown","rationale":"bad value"}';
    expect((await planWithOmega([review])).result.recommendation).toBe("review");
    state.content = '{"recommendation":"proceed"}';
    expect((await planWithOmega([blocked])).result.recommendation).toBe("stop");
  });
});
