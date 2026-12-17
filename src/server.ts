import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { resolve, relative, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config, publicConfig } from "./infra/config.js";
import { AuditLog } from "./infra/audit-log.js";
import { SonarClient } from "./integrations/sonar.js";
import { classifyIssue } from "./domain/risk.js";
import { planWithOmega, resumeDurableOmegaRuns } from "./agents/omega-planner.js";
import { runTirionTask, validateTirionPatch, applyPatchInWorktree } from "./agents/tirion-engineer.js";
import { buildMorningReport, renderMorningReportMarkdown } from "./report/morning-report.js";
import type { RunSummary } from "./domain/types.js";

const execFileAsync = promisify(execFile);
type SonarService = Pick<SonarClient, "getIssues" | "getQualityGate">;
export interface ServerDependencies {
  audit?: AuditLog;
  sonarFactory?: () => SonarService;
  planner?: typeof planWithOmega;
  tirionRunner?: typeof runTirionTask;
  patchValidator?: typeof validateTirionPatch;
  patchApplier?: typeof applyPatchInWorktree;
  gitStatus?: () => Promise<string>;
  getPublicConfig?: typeof publicConfig;
}

function send(res: ServerResponse, status: number, body: unknown, contentType = "application/json; charset=utf-8"): void {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(contentType.startsWith("application/json") ? JSON.stringify(body) : String(body));
}

async function bodyJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) { raw += chunk.toString(); if (raw.length > 1_000_000) throw new Error("Request body too large."); }
  return raw ? JSON.parse(raw) as Record<string, unknown> : {};
}

export function issueFilePath(component: string): string {
  const separator = component.indexOf(":");
  if (separator < 0) throw new Error("Sonar component does not contain a project-relative file path.");
  const candidate = component.slice(separator + 1).replaceAll("\\", "/");
  if (!candidate || candidate.startsWith("/") || candidate.split("/").includes("..")) throw new Error("Sonar component path is not safe.");
  const absolute = resolve(process.cwd(), candidate);
  const rel = relative(process.cwd(), absolute);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("Sonar component escapes the repository root.");
  return rel;
}

export function createApp(dependencies: ServerDependencies = {}): Server {
  const audit = dependencies.audit ?? new AuditLog(resolve(config.dataDir, "audit.jsonl"));
  const sonarFactory = dependencies.sonarFactory ?? (() => new SonarClient());
  const planner = dependencies.planner ?? planWithOmega;
  const tirionRunner = dependencies.tirionRunner ?? runTirionTask;
  const patchValidator = dependencies.patchValidator ?? validateTirionPatch;
  const patchApplier = dependencies.patchApplier ?? applyPatchInWorktree;
  const getGitStatus = dependencies.gitStatus ?? (async () => (await execFileAsync("git", ["status", "--porcelain"], { cwd: process.cwd() })).stdout);
  const getPublicConfig = dependencies.getPublicConfig ?? publicConfig;
  let activeRun: RunSummary | null = null;
  let latestReport: ReturnType<typeof buildMorningReport> | null = null;

  async function executeScan(run: RunSummary): Promise<void> {
    try {
      const sonar = sonarFactory();
      const issues = await sonar.getIssues();
      const findings = issues.map(classifyIssue);
      const gate = await sonar.getQualityGate();
      const plan = await planner(findings);
      let recommendation = plan.result.recommendation;
      if (findings.some((finding) => finding.classification === "BLOCKED")) recommendation = "stop";
      else if (findings.some((finding) => finding.classification === "REVIEW") && recommendation === "proceed") recommendation = "review";
      run.discovered = findings.length;
      run.safe = findings.filter((f) => f.classification === "SAFE").length;
      run.review = findings.filter((f) => f.classification === "REVIEW").length;
      run.blocked = findings.filter((f) => f.classification === "BLOCKED").length;
      run.status = recommendation === "proceed" && gate.status === "OK" ? "succeeded" : "needs_review";
      run.finishedAt = new Date().toISOString();
      run.message = `${recommendation.toUpperCase()}: ${plan.result.rationale} Omega run ${plan.runId}.`;
      latestReport = buildMorningReport({ run: { ...run }, findings, qualityGate: gate });
      await audit.append({ id: randomUUID(), at: new Date().toISOString(), runId: run.id, phase: "scan", status: "completed", details: { discovered: run.discovered, safe: run.safe, review: run.review, blocked: run.blocked, qualityGate: gate.status, omegaRunId: plan.runId, recommendation } });
    } catch (error) {
      run.status = "failed"; run.finishedAt = new Date().toISOString(); run.message = error instanceof Error ? error.message : "Unknown error";
      await audit.append({ id: randomUUID(), at: new Date().toISOString(), runId: run.id, phase: "scan", status: "failed", details: { message: run.message } });
    }
  }

  async function queueScan(): Promise<RunSummary> {
    if (activeRun?.status === "running" || activeRun?.status === "queued") throw new Error("A NightOps run is already active.");
    const run: RunSummary = { id: randomUUID(), status: "queued", startedAt: new Date().toISOString(), discovered: 0, safe: 0, review: 0, blocked: 0 };
    activeRun = run;
    await audit.append({ id: randomUUID(), at: new Date().toISOString(), runId: run.id, phase: "scan", status: "started", details: { source: "SonarQube Cloud" } });
    run.status = "running";
    void executeScan(run);
    return { ...run };
  }

  async function proposeRepair(issueKey: string) {
    const status = await getGitStatus();
    if (status.trim()) throw new Error("Main repository must be clean before generating a repair patch. Commit or stash unrelated changes first.");
    if (!latestReport) throw new Error("Run a SonarQube scan before requesting a repair.");
    const finding = latestReport.findings.find((item) => item.issue.key === issueKey);
    if (!finding) throw new Error("The requested issue is not present in the latest SonarQube report.");
    if (finding.classification !== "SAFE") throw new Error("Only SAFE findings can be sent to Tirion. REVIEW and BLOCKED findings require a human-led fix.");
    const targetPath = issueFilePath(finding.issue.component);
    const source = await readFile(resolve(process.cwd(), targetPath), "utf8");
    if (source.length > 40000) throw new Error("Target file exceeds the 40 KB repair context limit; split the repair manually.");
    const task = [
      "You are the Tirion Engineer in NightOps AI. Generate a minimal, reviewable repair for one SonarQube finding.",
      "Return ONLY a unified git diff. Do not use tools. Do not modify or mention any other file.",
      "The diff must modify exactly the existing target file shown below. Preserve behavior outside the issue.",
      "Never add suppressions, disable rules, change Sonar configuration or quality gates, add dependencies, alter tests, or perform broad refactors.",
      "If the issue cannot be fixed safely from the provided context, return exactly NO_SAFE_PATCH.",
      `Issue key: ${finding.issue.key}`, `Rule: ${finding.issue.rule}`, `Severity: ${finding.issue.severity}`, `Type: ${finding.issue.type}`,
      `Message: ${finding.issue.message}`, `Component: ${finding.issue.component}`, `Target file: ${targetPath}`, `Line: ${finding.issue.line ?? "not supplied"}`,
      "Current file content follows:", "```", source, "```"
    ].join("\n");
    const tirion = await tirionRunner(task, process.cwd(), targetPath, source);
    if (tirion.exitCode !== 0) throw new Error(`Tirion exited with code ${tirion.exitCode}.`);
    if (!tirion.patch) throw new Error(tirion.output.includes("NO_SAFE_PATCH") ? "Tirion declined: no safe patch was identified." : "Tirion did not return a unified diff. No files were changed.");
    const validation = await patchValidator(tirion.patch, targetPath, process.cwd());
    const proposal = { patchId: validation.patchId, issueKey, targetPath, status: "proposed", createdAt: new Date().toISOString(), additions: validation.additions, deletions: validation.deletions, sessionId: tirion.sessionId, patchPath: validation.patchPath };
    await writeFile(resolve(config.dataDir, "patches", `${validation.patchId}.json`), JSON.stringify(proposal, null, 2), { mode: 0o600 });
    await audit.append({ id: randomUUID(), at: new Date().toISOString(), runId: latestReport.run.id, phase: "tirion", status: "completed", details: { issueKey, targetPath, patchId: validation.patchId, sessionId: tirion.sessionId, additions: validation.additions, deletions: validation.deletions, validation: "git apply --check passed; patch not applied" } });
    return { ...proposal, patch: tirion.patch, note: "Patch validated but not applied. Human review is required." };
  }

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
      if (req.method === "GET" && url.pathname === "/") { const html = await readFile(resolve(process.cwd(), "src/web/index.html"), "utf8"); return send(res, 200, html, "text/html; charset=utf-8"); }
      if (req.method === "GET" && url.pathname === "/api/health") return send(res, 200, { ok: true, name: "NightOps AI", version: "0.1.0" });
      if (req.method === "GET" && url.pathname === "/api/config") return send(res, 200, getPublicConfig());
      if (req.method === "GET" && url.pathname === "/api/status") return send(res, 200, { activeRun, latestReport });
      if (req.method === "GET" && url.pathname === "/api/events") return send(res, 200, { events: await audit.list() });
      if (req.method === "GET" && url.pathname === "/api/overnight") {
        const statePath = resolve(config.dataDir, "overnight-state.json");
        const eventsPath = resolve(config.dataDir, "overnight-events.jsonl");
        const state = await readFile(statePath, "utf8").then((value) => JSON.parse(value) as Record<string, unknown>).catch(() => null);
        const rawEvents = await readFile(eventsPath, "utf8").catch(() => "");
        const events = rawEvents.split(/\r?\n/).filter(Boolean).slice(-100).flatMap((line) => { try { return [JSON.parse(line) as Record<string, unknown>]; } catch { return []; } });
        return send(res, 200, { state, events });
      }
      if (req.method === "GET" && url.pathname === "/api/report") {
        if (!latestReport) return send(res, 404, { error: "No report is available yet." });
        if (url.searchParams.get("format") === "markdown") return send(res, 200, renderMorningReportMarkdown(latestReport), "text/markdown; charset=utf-8");
        return send(res, 200, latestReport);
      }
      if (req.method === "POST" && url.pathname === "/api/scan") {
        if (!config.sonarToken || !config.sonarProjectKey) return send(res, 400, { error: "Configure SONAR_TOKEN and SONAR_PROJECT_KEY in .env before scanning." });
        const run = await queueScan(); return send(res, 202, { run });
      }
      if (req.method === "POST" && url.pathname === "/api/repair") {
        const body = await bodyJson(req);
        if (typeof body.issueKey !== "string" || !body.issueKey.trim()) return send(res, 400, { error: "issueKey is required." });
        const proposal = await proposeRepair(body.issueKey.trim());
        return send(res, 201, proposal);
      }
      if (req.method === "GET" && url.pathname === "/api/patches") {
        const patchDir = resolve(config.dataDir, "patches");
        const names = await readdir(patchDir).catch(() => []);
        const proposals = await Promise.all(names.filter((name) => name.endsWith(".json")).map(async (name) => {
          try { return JSON.parse(await readFile(resolve(patchDir, name), "utf8")) as Record<string, unknown>; } catch { return null; }
        }));
        return send(res, 200, { patches: proposals.filter(Boolean) });
      }
      const applyMatch = url.pathname.match(/^\/api\/patches\/([0-9a-f-]{36})\/apply$/i);
      if (req.method === "POST" && applyMatch) {
        const body = await bodyJson(req);
        if (body.approved !== true) return send(res, 400, { error: "Set approved=true to confirm applying this patch to an isolated worktree." });
        const patchId = applyMatch[1];
        if (!patchId) return send(res, 400, { error: "Invalid patch identifier." });
        const patchDir = resolve(config.dataDir, "patches");
        const metadataPath = resolve(patchDir, `${patchId}.json`);
        const metadata = JSON.parse(await readFile(metadataPath, "utf8")) as Record<string, unknown>;
        if (metadata.status !== "proposed" || metadata.patchId !== patchId || typeof metadata.patchPath !== "string") return send(res, 409, { error: "Patch is not in the proposed state." });
        const result = await patchApplier(patchId, metadata.patchPath, process.cwd(), true);
        const updated = { ...metadata, status: result.status, branchName: result.branchName, worktreePath: result.worktreePath, checks: result.checks, diffStat: result.diffStat };
        await writeFile(metadataPath, JSON.stringify(updated, null, 2), { mode: 0o600 });
        await audit.append({ id: randomUUID(), at: new Date().toISOString(), runId: String(latestReport?.run.id || patchId), phase: "verification", status: result.status === "tests_passed_waiting_for_sonar" ? "completed" : "failed", details: { patchId, branchName: result.branchName, worktreePath: result.worktreePath, checks: result.checks.map((check) => ({ name: check.name, ok: check.ok })) } });
        return send(res, 200, { ...updated, diff: result.diff, note: "Patch applied only in a separate local worktree. No commit, push, pull request, or merge was performed." });
      }
      return send(res, 404, { error: "Not found" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Internal error";
      const status = /not present|not found/i.test(message) ? 404 : /Only SAFE|Run a SonarQube scan|not safe|escapes|exceeds|prohibited|declined|already active|Main repository must be clean/i.test(message) ? 409 : 500;
      return send(res, status, { error: message });
    }
  });
}

export function startServer(server: Server = createApp()): Server {
  server.listen(config.port, config.host, () => {
    console.log(`NightOps AI listening at http://${config.host}:${config.port}`);
    console.log(`SonarQube configured: ${Boolean(config.sonarToken && config.sonarProjectKey)}`);
  });
  return server;
}

if (process.env.NODE_ENV !== "test" && process.env.NIGHTOPS_NO_AUTO_START !== "1") {
  void resumeDurableOmegaRuns().catch((error) => console.error("Omega recovery failed:", error));
  startServer();
}
