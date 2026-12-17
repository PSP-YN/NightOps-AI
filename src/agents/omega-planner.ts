import { agent, createOllamaChatProvider, ProviderRegistry, OmegaRuntime, FileDurableRunStore, DurableRunController, DurableRunWorker } from "@future-agi/omega-core";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { config } from "../infra/config.js";
import type { ClassifiedIssue } from "../domain/types.js";

export interface PlannerResult { recommendation: "proceed" | "review" | "stop"; rationale: string; }

export function deterministicPlan(findings: ClassifiedIssue[]): PlannerResult {
  if (findings.some((f) => f.classification === "BLOCKED")) return { recommendation: "stop", rationale: "Blocked findings require human review." };
  if (findings.some((f) => f.classification === "REVIEW")) return { recommendation: "review", rationale: "At least one finding is outside the low-risk allowlist." };
  return { recommendation: "proceed", rationale: "Every finding is within the low-risk allowlist." };
}

function createOmegaRuntime() {
  const provider = createOllamaChatProvider({ model: config.omegaModel, baseUrl: config.ollamaHost, numCtx: 8192, keepAlive: "5m", timeoutMs: 90000, think: false });
  const providers = new ProviderRegistry().register(provider);
  const runtime = new OmegaRuntime({ providers, maxTurns: 2, autoTracing: false, contextCapture: "off" });
  const store = new FileDurableRunStore(resolve(config.dataDir, "omega-runs.jsonl"));
  const controller = new DurableRunController({ runtime, store, maxRunDurationMs: 120000, heartbeatIntervalMs: 5000 });
  return { provider, runtime, store, controller };
}

function createRecoveryWorker(controller: DurableRunController) {
  return new DurableRunWorker({
    controller,
    workerId: "nightops-local-worker",
    idleTimeoutMs: 250,
    pollIntervalMs: 50,
    recoverStaleAfterMs: 30000
  });
}

/** Resume queued work and reclaim stale running jobs from the durable Omega journal. */
export async function resumeDurableOmegaRuns() {
  await mkdir(config.dataDir, { recursive: true });
  const { controller } = createOmegaRuntime();
  return createRecoveryWorker(controller).run();
}

export async function planWithOmega(findings: ClassifiedIssue[]): Promise<{ result: PlannerResult; runId: string }> {
  await mkdir(config.dataDir, { recursive: true });
  const { provider, store, controller } = createOmegaRuntime();
  const planner = agent({
    id: "nightops-risk-planner", name: "NightOps Risk Planner", model: provider.id, temperature: 0, tools: [],
    instructions: "You are a conservative software-maintenance risk planner. Return ONLY a JSON object with keys recommendation (proceed|review|stop) and rationale (string). If any BLOCKED issue exists, choose stop. If any REVIEW issue exists, choose review. Choose proceed only when every issue is SAFE. Never suggest suppressing findings, weakening quality gates, destructive changes, or automatic merges."
  });
  const record = await controller.submit(planner.spec, { input: JSON.stringify({ findings: findings.map((f) => ({ key: f.issue.key, severity: f.issue.severity, type: f.issue.type, classification: f.classification, reasons: f.reasons })) }) }, { metadata: { application: "NightOps AI", task: "risk-plan" } });
  await createRecoveryWorker(controller).run();
  const completed = await store.get(record.id);
  let result = deterministicPlan(findings);
  const content = completed?.output?.content;
  if (typeof content === "string") {
    const candidate = content.match(/\{[\s\S]*\}/)?.[0];
    if (candidate) {
      try {
        const parsed = JSON.parse(candidate) as Partial<PlannerResult>;
        if (["proceed", "review", "stop"].includes(String(parsed.recommendation)) && typeof parsed.rationale === "string") result = { recommendation: parsed.recommendation as PlannerResult["recommendation"], rationale: parsed.rationale };
      } catch { /* deterministic policy remains authoritative */ }
    }
  }
  const safe = deterministicPlan(findings);
  if (safe.recommendation === "stop" || (safe.recommendation === "review" && result.recommendation === "proceed")) result = safe;
  return { result, runId: record.id };
}
