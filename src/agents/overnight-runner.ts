import { randomUUID } from "node:crypto";
import { appendFile, mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, resolve } from "node:path";
import type { RunSummary } from "../domain/types.js";
import type { buildMorningReport } from "../report/morning-report.js";

type MorningReport = ReturnType<typeof buildMorningReport>;
export interface OvernightPatch { issueKey?: string; status?: string; }
export interface OvernightApi {
  scan(): Promise<{ status: number; error?: string }>;
  status(): Promise<{ activeRun: RunSummary | null }>;
  report(): Promise<MorningReport>;
  patches(): Promise<OvernightPatch[]>;
  repair(issueKey: string): Promise<{ status: number; error?: string }>;
}
export interface OvernightState {
  id: string;
  status: "running" | "completed" | "interrupted";
  startedAt: string;
  deadlineAt: string;
  nextCycleAt: string;
  cycleCount: number;
  lastCycleAt?: string;
  lastCycleStatus?: "completed" | "failed";
  lastRunStatus?: string;
  lastQualityGate?: string;
  lastFindings?: number;
  lastPatchProposals?: number;
  recoveredAt?: string;
  completedAt?: string;
}
export interface OvernightOptions {
  dataDir: string;
  durationMs: number;
  intervalMs: number;
  api: OvernightApi;
  maxRepairsPerCycle?: number;
  pollIntervalMs?: number;
  maxPolls?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
}

const defaultSleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolveSleep) => {
  if (signal?.aborted || ms <= 0) return resolveSleep();
  const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolveSleep(); };
  const timer = setTimeout(done, ms);
  signal?.addEventListener("abort", done, { once: true });
});

async function acquireLock(path: string, now: number): Promise<() => Promise<void>> {
  await mkdir(dirname(path), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(path, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, host: hostname(), startedAt: new Date(now).toISOString() }));
      await handle.sync(); await handle.close();
      return async () => { await unlink(path).catch(() => undefined); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let owner: { pid?: number; host?: string } = {};
      try { owner = JSON.parse(await readFile(path, "utf8")) as typeof owner; } catch { throw new Error("Overnight lock exists but is unreadable; inspect .nightops/overnight.lock before starting another runner."); }
      if (owner.host !== hostname() || !Number.isInteger(owner.pid)) throw new Error("An overnight runner lock exists on another host or has no valid PID.");
      try { process.kill(owner.pid!, 0); throw new Error(`Another NightOps overnight runner is active (PID ${owner.pid}).`); }
      catch (probeError) {
        if ((probeError as NodeJS.ErrnoException).code !== "ESRCH") throw probeError;
      }
      await unlink(path).catch(() => undefined);
    }
  }
  throw new Error("Could not acquire the overnight-run lock.");
}

async function saveState(path: string, state: OvernightState): Promise<void> {
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tempPath, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(tempPath, path);
}

async function appendEvent(path: string, event: Record<string, unknown>): Promise<void> {
  await appendFile(path, `${JSON.stringify(event)}\n`, { mode: 0o600 });
}

async function loadState(path: string, now: number, durationMs: number): Promise<{ state: OvernightState; resumed: boolean }> {
  try {
    const existing = JSON.parse(await readFile(path, "utf8")) as OvernightState;
    if (existing.status !== "completed" && Number.isFinite(Date.parse(existing.deadlineAt)) && Date.parse(existing.deadlineAt) > now) {
      return { state: { ...existing, status: "running", recoveredAt: new Date(now).toISOString() }, resumed: true };
    }
  } catch { /* no resumable state: start a new run */ }
  const startedAt = new Date(now).toISOString();
  return { state: { id: randomUUID(), status: "running", startedAt, deadlineAt: new Date(now + durationMs).toISOString(), nextCycleAt: startedAt, cycleCount: 0 }, resumed: false };
}

async function waitForRun(api: OvernightApi, maxPolls: number, pollIntervalMs: number, sleep: OvernightOptions["sleep"], signal?: AbortSignal): Promise<RunSummary> {
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    if (signal?.aborted) throw new Error("Overnight run interrupted.");
    const status = await api.status();
    const run = status.activeRun;
    if (run && run.status !== "running" && run.status !== "queued") return run;
    if (sleep) await sleep(pollIntervalMs, signal); else await defaultSleep(pollIntervalMs, signal);
  }
  throw new Error("Timed out waiting for the active NightOps scan.");
}

export async function runOvernight(options: OvernightOptions): Promise<OvernightState> {
  if (!Number.isFinite(options.durationMs) || options.durationMs <= 0) throw new Error("durationMs must be a positive number.");
  if (!Number.isFinite(options.intervalMs) || options.intervalMs <= 0) throw new Error("intervalMs must be a positive number.");
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const maxRepairs = Math.max(0, options.maxRepairsPerCycle ?? 1);
  const pollIntervalMs = Math.max(0, options.pollIntervalMs ?? 1000);
  const maxPolls = Math.max(1, options.maxPolls ?? 180);
  const dataDir = resolve(options.dataDir);
  const statePath = resolve(dataDir, "overnight-state.json");
  const eventsPath = resolve(dataDir, "overnight-events.jsonl");
  const releaseLock = await acquireLock(resolve(dataDir, "overnight.lock"), now());
  try {
    await mkdir(dataDir, { recursive: true });
    const loaded = await loadState(statePath, now(), options.durationMs);
    const state = loaded.state;
    await saveState(statePath, state);
    await appendEvent(eventsPath, { at: new Date(now()).toISOString(), runId: state.id, phase: "runner", status: loaded.resumed ? "resumed" : "started", details: { deadlineAt: state.deadlineAt, previousCycleCount: state.cycleCount } });
    if (loaded.resumed) {
      const waitUntil = Date.parse(state.nextCycleAt) - now();
      if (waitUntil > 0) await sleep(Math.min(waitUntil, Math.max(0, Date.parse(state.deadlineAt) - now())), options.signal);
    }

    while (now() < Date.parse(state.deadlineAt) && !options.signal?.aborted) {
      const cycleId = randomUUID();
      const cycleStartedAt = now();
      let cycleStatus: "completed" | "failed" = "completed";
      let runStatus = "unknown"; let qualityGate = "UNKNOWN"; let findingsCount = 0; let patchProposals = 0;
      let errorMessage: string | undefined;
      await appendEvent(eventsPath, { at: new Date(cycleStartedAt).toISOString(), runId: state.id, cycleId, phase: "cycle", status: "started", details: { cycle: state.cycleCount + 1 } });
      try {
        const scan = await options.api.scan();
        if (scan.status !== 202 && scan.status !== 409) throw new Error(scan.error || `Scan request returned HTTP ${scan.status}.`);
        const run = await waitForRun(options.api, maxPolls, pollIntervalMs, sleep, options.signal);
        runStatus = run.status;
        if (run.status === "failed") throw new Error(run.message || "NightOps scan failed.");
        const report = await options.api.report();
        qualityGate = report.qualityGate.status;
        findingsCount = report.findings.length;
        if ((report.run.message ?? "").startsWith("PROCEED") && maxRepairs > 0) {
          const existing = await options.api.patches();
          const known = new Set(existing.filter((item) => item.status === "proposed" || item.status === "tests_passed_waiting_for_sonar" || item.status === "verification_failed").map((item) => item.issueKey).filter((key): key is string => Boolean(key)));
          for (const finding of report.findings) {
            if (patchProposals >= maxRepairs) break;
            if (finding.classification !== "SAFE" || known.has(finding.issue.key)) continue;
            const result = await options.api.repair(finding.issue.key);
            if (result.status === 201) { patchProposals += 1; known.add(finding.issue.key); }
          }
        }
      } catch (error) {
        cycleStatus = "failed";
        errorMessage = error instanceof Error ? error.message : "Unknown overnight cycle error.";
      }
      state.cycleCount += 1;
      state.lastCycleAt = new Date(now()).toISOString();
      state.lastCycleStatus = cycleStatus;
      state.lastRunStatus = runStatus;
      state.lastQualityGate = qualityGate;
      state.lastFindings = findingsCount;
      state.lastPatchProposals = patchProposals;
      state.nextCycleAt = new Date(Math.min(now() + options.intervalMs, Date.parse(state.deadlineAt))).toISOString();
      await saveState(statePath, state);
      await appendEvent(eventsPath, { at: state.lastCycleAt, runId: state.id, cycleId, phase: "cycle", status: cycleStatus, details: { runStatus, qualityGate, findings: findingsCount, patchProposals, ...(errorMessage ? { error: errorMessage } : {}) } });
      const remaining = Date.parse(state.deadlineAt) - now();
      if (remaining > 0 && !options.signal?.aborted) await sleep(Math.min(options.intervalMs, remaining), options.signal);
    }

    state.status = options.signal?.aborted ? "interrupted" : "completed";
    state.completedAt = new Date(now()).toISOString();
    await saveState(statePath, state);
    await appendEvent(eventsPath, { at: state.completedAt, runId: state.id, phase: "runner", status: state.status, details: { cycleCount: state.cycleCount } });
    return state;
  } finally {
    await releaseLock();
  }
}

export function createLocalOvernightApi(baseUrl: string): OvernightApi {
  async function request(path: string, init?: RequestInit) {
    const response = await fetch(`${baseUrl}${path}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
    const text = await response.text();
    let data: Record<string, unknown> = {};
    try { data = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { data = { error: text }; }
    return { status: response.status, data, error: typeof data.error === "string" ? data.error : undefined };
  }
  return {
    scan: async () => { const result = await request("/api/scan", { method: "POST" }); return { status: result.status, ...(result.error ? { error: result.error } : {}) }; },
    status: async () => { const result = await request("/api/status"); if (result.status !== 200) throw new Error(result.error || `Status request returned HTTP ${result.status}.`); return result.data as unknown as { activeRun: RunSummary | null }; },
    report: async () => { const result = await request("/api/report"); if (result.status !== 200) throw new Error(result.error || `Report request returned HTTP ${result.status}.`); return result.data as unknown as MorningReport; },
    patches: async () => { const result = await request("/api/patches"); if (result.status !== 200) throw new Error(result.error || `Patch request returned HTTP ${result.status}.`); return Array.isArray(result.data.patches) ? result.data.patches as OvernightPatch[] : []; },
    repair: async (issueKey: string) => { const result = await request("/api/repair", { method: "POST", body: JSON.stringify({ issueKey }) }); return { status: result.status, ...(result.error ? { error: result.error } : {}) }; }
  };
}
