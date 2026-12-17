import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp, issueFilePath, startServer } from "../src/server.js";
import { config } from "../src/infra/config.js";
import { AuditLog } from "../src/infra/audit-log.js";
import type { SonarIssue } from "../src/domain/types.js";

const safeIssue: SonarIssue = { key: "safe-1", rule: "ts:S100", severity: "MINOR", type: "CODE_SMELL", message: "Simplify this expression", component: "project:src/domain/risk.ts", project: "project", line: 4 };
const reviewIssue: SonarIssue = { ...safeIssue, key: "review-1", severity: "MAJOR", type: "BUG", message: "Review this bug" };
const blockedIssue: SonarIssue = { ...safeIssue, key: "blocked-1", severity: "CRITICAL", type: "VULNERABILITY", message: "Security finding" };
const id = "123e4567-e89b-42d3-a456-426614174000";
const patch = "diff --git a/src/domain/risk.ts b/src/domain/risk.ts\n--- a/src/domain/risk.ts\n+++ b/src/domain/risk.ts\n@@ -1 +1 @@\n-old\n+new\n";

let temp = "";
let oldConfig: { dataDir: string; sonarToken: string; sonarProjectKey: string };
const servers: Server[] = [];
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "nightops-server-"));
  oldConfig = { dataDir: config.dataDir, sonarToken: config.sonarToken, sonarProjectKey: config.sonarProjectKey };
  config.dataDir = temp; config.sonarToken = ""; config.sonarProjectKey = "";
  await mkdir(join(temp, "patches"), { recursive: true });
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  config.dataDir = oldConfig.dataDir; config.sonarToken = oldConfig.sonarToken; config.sonarProjectKey = oldConfig.sonarProjectKey;
  if (temp) await rm(temp, { recursive: true, force: true });
});

async function withServer<T>(server: Server, callback: (base: string) => Promise<T>): Promise<T> {
  servers.push(server);
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve()); });
  const address = server.address() as AddressInfo;
  try { return await callback(`http://127.0.0.1:${address.port}`); }
  finally { await new Promise<void>((resolve) => server.close(() => resolve())); servers.splice(servers.indexOf(server), 1); }
}

async function waitForRun(base: string, expected: string) {
  for (let i = 0; i < 40; i += 1) {
    const status = await fetch(`${base}/api/status`).then((r) => r.json()) as { activeRun?: { status?: string } };
    if (status.activeRun?.status === expected) return status.activeRun;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Run did not reach ${expected}.`);
}

describe("NightOps HTTP API", () => {
  it("serves dashboard, health, config, status, event, report, patch, and error routes", async () => {
    const audit = new AuditLog(join(temp, "audit.jsonl"));
    const app = createApp({ audit, gitStatus: async () => "", getPublicConfig: () => ({ sonarConfigured: false }) as never });
    await withServer(app, async (base) => {
      const page = await fetch(base); expect(page.status).toBe(200); expect(await page.text()).toContain("NightOps AI");
      expect((await fetch(`${base}/api/health`).then((r) => r.json())).ok).toBe(true);
      expect((await fetch(`${base}/api/config`).then((r) => r.json())).sonarConfigured).toBe(false);
      expect(await fetch(`${base}/api/status`).then((r) => r.json())).toMatchObject({ activeRun: null, latestReport: null });
      expect((await fetch(`${base}/api/events`).then((r) => r.json())).events).toEqual([]);
      expect(await fetch(`${base}/api/overnight`).then((r) => r.json())).toEqual({ state: null, events: [] });
      expect((await fetch(`${base}/api/patches`).then((r) => r.json())).patches).toEqual([]);
      expect((await fetch(`${base}/api/report`)).status).toBe(404);
      expect((await fetch(`${base}/api/report?format=markdown`)).status).toBe(404);
      expect((await fetch(`${base}/api/scan`, { method: "POST" })).status).toBe(400);
      expect((await fetch(`${base}/api/repair`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(400);
      expect((await fetch(`${base}/api/repair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ issueKey: "x" }) })).status).toBe(409);
      expect((await fetch(`${base}/api/patches/${id}/apply`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(400);
      expect((await fetch(`${base}/unknown`)).status).toBe(404);
      expect((await fetch(`${base}/api/repair`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" })).status).toBe(500);
    });
  });

  it("returns persisted overnight checkpoints and valid event lines", async () => {
    const state = { id: "overnight-test", status: "running", deadlineAt: "2026-12-18T06:00:00.000Z", cycleCount: 2 };
    await writeFile(join(temp, "overnight-state.json"), JSON.stringify(state));
    await writeFile(join(temp, "overnight-events.jsonl"), `not-json\n${JSON.stringify({ at: "now", phase: "cycle", status: "completed" })}\n`);
    const app = createApp({ audit: new AuditLog(join(temp, "audit.jsonl")) });
    await withServer(app, async (base) => {
      const result = await fetch(`${base}/api/overnight`).then((r) => r.json());
      expect(result.state).toMatchObject({ id: "overnight-test", cycleCount: 2 });
      expect(result.events).toEqual([{ at: "now", phase: "cycle", status: "completed" }]);
    });
  });

  it("runs a scan, enforces risk policy, renders reports, and proposes a Tirion patch", async () => {
    config.sonarToken = "test-token"; config.sonarProjectKey = "project";
    const audit = new AuditLog(join(temp, "audit.jsonl"));
    const sonar = { getIssues: vi.fn().mockResolvedValue([safeIssue, reviewIssue, blockedIssue]), getQualityGate: vi.fn().mockResolvedValue({ status: "OK", conditions: [{ metricKey: "new_coverage", status: "OK" }] }) };
    const planner = vi.fn().mockResolvedValue({ result: { recommendation: "proceed", rationale: "Model recommends proceeding." }, runId: "omega-test" });
    const tirionRunner = vi.fn().mockResolvedValue({ exitCode: 0, output: "patch ready", sessionId: "sess-test", patch });
    const patchValidator = vi.fn().mockResolvedValue({ patchId: id, patchPath: join(temp, "patches", `${id}.patch`), targetPath: "src/domain/risk.ts", additions: 1, deletions: 1 });
    const patchApplier = vi.fn().mockResolvedValue({ status: "tests_passed_waiting_for_sonar", branchName: `nightops/repair/${id}`, worktreePath: "/tmp/nightops-worktree", checks: [{ name: "tests", ok: true, output: "12 passed" }], diffStat: "1 file changed", diff: patch });
    const app = createApp({ audit, sonarFactory: () => sonar, planner, tirionRunner, patchValidator, patchApplier, gitStatus: async () => "" });
    await withServer(app, async (base) => {
      const started = await fetch(`${base}/api/scan`, { method: "POST" }); expect(started.status).toBe(202);
      const run = await waitForRun(base, "needs_review");
      expect(run).toMatchObject({ discovered: 3, safe: 1, review: 1, blocked: 1 });
      const report = await fetch(`${base}/api/report`).then((r) => r.json());
      expect(report.qualityGate.status).toBe("OK"); expect(report.findings).toHaveLength(3);
      expect(await fetch(`${base}/api/report?format=markdown`).then((r) => r.text())).toContain("NightOps Morning Report");
      const proposalResponse = await fetch(`${base}/api/repair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ issueKey: "safe-1" }) });
      expect(proposalResponse.status).toBe(201);
      const proposal = await proposalResponse.json(); expect(proposal).toMatchObject({ patchId: id, targetPath: "src/domain/risk.ts", status: "proposed" });
      expect(tirionRunner).toHaveBeenCalledWith(expect.stringContaining("safe-1"), process.cwd(), "src/domain/risk.ts", expect.stringContaining("severityScore"));
      expect((await fetch(`${base}/api/patches`).then((r) => r.json())).patches).toHaveLength(1);
      expect((await fetch(`${base}/api/repair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ issueKey: "blocked-1" }) })).status).toBe(409);
      expect((await fetch(`${base}/api/repair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ issueKey: "missing" }) })).status).toBe(404);
      const applied = await fetch(`${base}/api/patches/${id}/apply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approved: true }) });
      expect(applied.status).toBe(200); const appliedData = await applied.json();
      expect(appliedData.status).toBe("tests_passed_waiting_for_sonar"); expect(appliedData.note).toContain("No commit, push");
      expect(patchApplier).toHaveBeenCalledWith(id, join(temp, "patches", `${id}.patch`), process.cwd(), true);
      expect((await fetch(`${base}/api/patches`).then((r) => r.json())).patches[0].status).toBe("tests_passed_waiting_for_sonar");
      const events = (await fetch(`${base}/api/events`).then((r) => r.json())).events;
      expect(events.some((event: { phase: string }) => event.phase === "verification")).toBe(true);
    });
  });

  it("records scan failures and prevents concurrent scans", async () => {
    config.sonarToken = "test-token"; config.sonarProjectKey = "project";
    let release!: (issues: SonarIssue[]) => void;
    const delayed = new Promise<SonarIssue[]>((resolve) => { release = resolve; });
    const sonar = { getIssues: vi.fn().mockReturnValue(delayed), getQualityGate: vi.fn().mockResolvedValue({ status: "OK", conditions: [] }) };
    const app = createApp({ audit: new AuditLog(join(temp, "audit.jsonl")), sonarFactory: () => sonar, planner: async () => ({ result: { recommendation: "proceed", rationale: "ok" }, runId: "omega" }) });
    await withServer(app, async (base) => {
      expect((await fetch(`${base}/api/scan`, { method: "POST" })).status).toBe(202);
      expect((await fetch(`${base}/api/scan`, { method: "POST" })).status).toBe(409);
      release([safeIssue]);
      await waitForRun(base, "succeeded");
    });

    const failing = createApp({ audit: new AuditLog(join(temp, "failed-audit.jsonl")), sonarFactory: () => ({ getIssues: async () => { throw new Error("Sonar unavailable"); }, getQualityGate: async () => ({ status: "OK", conditions: [] }) }), planner: async () => ({ result: { recommendation: "proceed", rationale: "unused" }, runId: "omega" }) });
    await withServer(failing, async (base) => {
      expect((await fetch(`${base}/api/scan`, { method: "POST" })).status).toBe(202);
      const run = await waitForRun(base, "failed"); expect(run.message).toContain("Sonar unavailable");
    });
  });
});

describe("Sonar component path validation", () => {
  it("accepts repository-relative components and rejects traversal", () => {
    expect(issueFilePath("project:src/server.ts")).toBe("src/server.ts");
    expect(() => issueFilePath("project:../.env")).toThrow(/not safe/);
    expect(() => issueFilePath("project:/etc/passwd")).toThrow(/not safe/);
    expect(() => issueFilePath("no-separator")).toThrow(/does not contain/);
  });
});


describe("server bootstrap", () => {
  it("starts the HTTP listener and reports local configuration", () => {
    const fake = { listen: vi.fn((_port: unknown, _host: unknown, callback?: () => void) => { callback?.(); return fake; }) };
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      expect(startServer(fake as unknown as Server)).toBe(fake);
      expect(fake.listen).toHaveBeenCalledWith(config.port, config.host, expect.any(Function));
      expect(log).toHaveBeenCalledTimes(2);
    } finally { log.mockRestore(); }
  });
});
