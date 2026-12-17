import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import { createLocalOvernightApi, runOvernight } from "../src/agents/overnight-runner.js";
import type { RunSummary } from "../src/domain/types.js";

let temp = "";
afterEach(async () => { if (temp) await rm(temp, { recursive: true, force: true }); vi.unstubAllGlobals(); });
async function makeTemp() { temp = await mkdtemp(join(tmpdir(), "nightops-overnight-")); return temp; }
const safeFinding = { classification: "SAFE", score: 10, reasons: ["low risk"], issue: { key: "issue-safe", rule: "ts:S100", severity: "MINOR", type: "CODE_SMELL", message: "Small cleanup", component: "project:src/a.ts", project: "project" } };
const completedRun: RunSummary = { id: "scan-1", status: "succeeded", startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:01:00.000Z", discovered: 1, safe: 1, review: 0, blocked: 0, message: "PROCEED: all safe." };
function fakeApi(overrides: Partial<Parameters<typeof runOvernight>[0]["api"]> = {}) {
  return {
    scan: async () => ({ status: 202 }),
    status: async () => ({ activeRun: completedRun }),
    report: async () => ({ run: completedRun, findings: [safeFinding], qualityGate: { status: "OK", conditions: [] }, generatedAt: "2026-01-01T00:01:00.000Z", policy: { autoMerge: false } }),
    patches: async () => [],
    repair: async () => ({ status: 201 }),
    ...overrides
  } as Parameters<typeof runOvernight>[0]["api"];
}

describe("six-hour overnight scheduler", () => {
  it("runs a cycle, proposes only a safe patch, and writes durable state and events", async () => {
    const dir = await makeTemp(); let current = Date.UTC(2026, 11, 18); const repairs: string[] = [];
    const api = fakeApi({ repair: async (issueKey) => { repairs.push(issueKey); return { status: 201 }; } });
    const state = await runOvernight({ dataDir: dir, durationMs: 10, intervalMs: 10, api, now: () => current, sleep: async (ms) => { current += ms; }, pollIntervalMs: 0, maxPolls: 1 });
    expect(state.status).toBe("completed"); expect(state.cycleCount).toBe(1); expect(state.lastPatchProposals).toBe(1);
    expect(repairs).toEqual(["issue-safe"]);
    const saved = JSON.parse(await readFile(join(dir, "overnight-state.json"), "utf8")); expect(saved.id).toBe(state.id);
    const events = (await readFile(join(dir, "overnight-events.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(events.map((event) => event.status)).toEqual(["started", "started", "completed", "completed"]);
  });

  it("resumes an interrupted run from its persisted deadline and cycle count", async () => {
    const dir = await makeTemp(); let current = Date.UTC(2026, 11, 18);
    const prior = { id: "resume-this-run", status: "interrupted", startedAt: new Date(current - 1000).toISOString(), deadlineAt: new Date(current + 20).toISOString(), nextCycleAt: new Date(current).toISOString(), cycleCount: 4 };
    await writeFile(join(dir, "overnight-state.json"), JSON.stringify(prior));
    const state = await runOvernight({ dataDir: dir, durationMs: 99999, intervalMs: 20, api: fakeApi(), now: () => current, sleep: async (ms) => { current += ms; }, pollIntervalMs: 0, maxPolls: 1 });
    expect(state.id).toBe("resume-this-run"); expect(state.cycleCount).toBe(5); expect(state.recoveredAt).toBeDefined(); expect(state.status).toBe("completed");
    const events = (await readFile(join(dir, "overnight-events.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(events[0].status).toBe("resumed");
  });

  it("does not generate patches when Omega recommends review", async () => {
    const dir = await makeTemp(); let current = 1000; let repairs = 0;
    const api = fakeApi({ report: async () => ({ run: { ...completedRun, message: "REVIEW: human review required" }, findings: [safeFinding], qualityGate: { status: "OK", conditions: [] }, generatedAt: "now", policy: { autoMerge: false } }), repair: async () => { repairs += 1; return { status: 201 }; } });
    const state = await runOvernight({ dataDir: dir, durationMs: 1, intervalMs: 1, api, now: () => current, sleep: async (ms) => { current += ms; }, pollIntervalMs: 0, maxPolls: 1 });
    expect(state.lastPatchProposals).toBe(0); expect(repairs).toBe(0);
  });

  it("records failed cycles and continues to the scheduled end", async () => {
    const dir = await makeTemp(); let current = 1000;
    const state = await runOvernight({ dataDir: dir, durationMs: 1, intervalMs: 1, api: fakeApi({ scan: async () => ({ status: 400, error: "Sonar token missing" }) }), now: () => current, sleep: async (ms) => { current += ms; }, pollIntervalMs: 0, maxPolls: 1 });
    expect(state.status).toBe("completed"); expect(state.lastCycleStatus).toBe("failed");
    const log = await readFile(join(dir, "overnight-events.jsonl"), "utf8"); expect(log).toContain("Sonar token missing");
  });

  it("recovers a stale lock, uses the built-in sleep, and polls a running scan", async () => {
    const dir = await makeTemp();
    await writeFile(join(dir, "overnight.lock"), JSON.stringify({ pid: 999999999, host: hostname(), startedAt: new Date().toISOString() }));
    let polls = 0;
    const api = fakeApi({ status: async () => ({ activeRun: ++polls === 1 ? { ...completedRun, status: "running" } : completedRun }) });
    const state = await runOvernight({ dataDir: dir, durationMs: 100, intervalMs: 100, api, pollIntervalMs: 0, maxPolls: 2 });
    expect(state.status).toBe("completed");
    expect(polls).toBe(2);
    await expect(readFile(join(dir, "overnight.lock"), "utf8")).rejects.toThrow();
  });

  it("marks a pre-aborted run interrupted and rejects a second live runner lock", async () => {
    const dir = await makeTemp(); const controller = new AbortController(); controller.abort();
    const state = await runOvernight({ dataDir: dir, durationMs: 100, intervalMs: 10, api: fakeApi(), signal: controller.signal });
    expect(state.status).toBe("interrupted"); expect(state.cycleCount).toBe(0);
    await writeFile(join(dir, "overnight.lock"), JSON.stringify({ pid: process.pid, host: hostname(), startedAt: new Date().toISOString() }));
    await expect(runOvernight({ dataDir: dir, durationMs: 100, intervalMs: 10, api: fakeApi() })).rejects.toThrow(/another NightOps overnight runner is active/i);
  });
});

describe("local overnight API adapter", () => {
  it("maps local HTTP endpoints and returns useful status/error data", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 202 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ activeRun: completedRun }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ run: completedRun, findings: [], qualityGate: { status: "OK", conditions: [] }, generatedAt: "now", policy: { autoMerge: false } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ patches: [{ issueKey: "k", status: "proposed" }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "review required" }), { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    const api = createLocalOvernightApi("http://127.0.0.1:3211");
    expect((await api.scan()).status).toBe(202);
    expect((await api.status()).activeRun?.id).toBe("scan-1");
    expect((await api.report()).run.id).toBe("scan-1");
    expect((await api.patches())[0].issueKey).toBe("k");
    expect(await api.repair("k")).toMatchObject({ status: 409, error: "review required" });
  });
});
