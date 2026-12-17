import { spawn } from "node:child_process";
import { mkdir, writeFile, unlink, symlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve, relative, isAbsolute, dirname } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { config } from "../infra/config.js";

const execFileAsync = promisify(execFile);
const forbiddenPath = /(^|\/)(\.env($|\.)|node_modules|\.git|\.nightops)(\/|$)|(^|\/)(package(-lock)?\.json|tsconfig\.json|sonar-project\.properties)$/i;
const suppressionPattern = /NOSONAR|sonar\.(exclusions|qualitygate)|@SuppressWarnings|eslint-disable|@ts-ignore|@ts-nocheck/i;

export interface TirionResult {
  exitCode: number;
  output: string;
  sessionId: string | null;
  patch: string | null;
}

export interface PatchValidation {
  patchId: string;
  patchPath: string;
  targetPath: string;
  additions: number;
  deletions: number;
}

export function extractUnifiedDiff(output: string): string | null {
  const fenced = output.match(/```(?:diff|patch)?\s*([\s\S]*?)```/i);
  const source = fenced?.[1] ?? output;
  const start = source.indexOf("diff --git ");
  if (start < 0) return null;
  let patch = source.slice(start);
  const end = patch.search(/\n(?:tirion:|warning:|error:)/i);
  if (end >= 0) patch = patch.slice(0, end);
  patch = patch.trim().replace(/\r/g, "");
  return patch.startsWith("diff --git ") ? `${patch}\n` : null;
}

function patchPaths(patch: string): { oldPaths: string[]; newPaths: string[] } {
  return {
    oldPaths: [...patch.matchAll(/^--- a\/(.+)$/gm)].map((match) => match[1] || ""),
    newPaths: [...patch.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((match) => match[1] || "")
  };
}

async function diffFromReplacement(targetPath: string, original: string, modified: string): Promise<string | null> {
  if (original === modified) return null;
  const tempDir = resolve(config.dataDir, "tirion-tmp");
  await mkdir(tempDir, { recursive: true });
  const id = randomUUID();
  const beforePath = resolve(tempDir, `${id}.before`);
  const afterPath = resolve(tempDir, `${id}.after`);
  await writeFile(beforePath, original, { mode: 0o600, flag: "wx" });
  await writeFile(afterPath, modified, { mode: 0o600, flag: "wx" });
  try {
    let diff = "";
    try {
      const result = await execFileAsync("diff", ["-u", "--label", `a/${targetPath}`, "--label", `b/${targetPath}`, beforePath, afterPath], { maxBuffer: 1024 * 1024 });
      diff = result.stdout;
    } catch (error) {
      const result = error as Error & { stdout?: string };
      if (typeof result.stdout !== "string") throw error;
      diff = result.stdout;
    }
    if (!diff.trim()) return null;
    return `diff --git a/${targetPath} b/${targetPath}\n${diff}`;
  } finally {
    await Promise.all([unlink(beforePath).catch(() => undefined), unlink(afterPath).catch(() => undefined)]);
  }
}

export async function buildPatchFromTirionOutput(output: string, targetPath: string, originalContent: string): Promise<string | null> {
  const unified = extractUnifiedDiff(output);
  if (unified) return unified;
  if (output.includes("NO_SAFE_PATCH")) return null;
  const fenced = output.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const source = fenced?.[1] ?? output;
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let payload: unknown;
  try { payload = JSON.parse(source.slice(start, end + 1)); } catch { return null; }
  if (!payload || typeof payload !== "object") return null;
  const proposal = payload as { name?: unknown; arguments?: { operations?: unknown } };
  if (proposal.name !== "apply_patch" || !Array.isArray(proposal.arguments?.operations) || proposal.arguments.operations.length !== 1) return null;
  const operation = proposal.arguments.operations[0] as { kind?: unknown; path?: unknown; search?: unknown; replace?: unknown };
  if (operation.kind !== "search_replace" || operation.path !== targetPath || typeof operation.search !== "string" || typeof operation.replace !== "string" || !operation.search.length) return null;
  const first = originalContent.indexOf(operation.search);
  if (first < 0 || originalContent.indexOf(operation.search, first + operation.search.length) >= 0) return null;
  const modified = originalContent.slice(0, first) + operation.replace + originalContent.slice(first + operation.search.length);
  if (modified.length > 40000) return null;
  return await diffFromReplacement(targetPath, originalContent, modified);
}

export async function runTirionTask(task: string, cwd: string, targetPath: string, originalContent: string): Promise<TirionResult> {
  const child = spawn(config.tirionBin, [
    "--config-set", config.tirionConfigSet, "--mode", "ask",
    "--max-output-tokens", "3000", "--max-model-requests", "1",
    "--timeout", "180", "--prompt", task
  ], { cwd, env: { ...process.env, OLLAMA_NUM_CTX: "16384", OLLAMA_KEEP_ALIVE: "5m" }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
  const exitCode = await new Promise<number>((resolveExit, reject) => {
    const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error("Tirion task timed out after 190 seconds.")); }, 190000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => { clearTimeout(timer); resolveExit(code ?? 1); });
  });
  const sessionId = output.match(/tirion: session (sess_[a-zA-Z0-9]+)/)?.[1] ?? null;
  const boundedOutput = output.slice(-40000);
  const patch = exitCode === 0 ? await buildPatchFromTirionOutput(boundedOutput, targetPath, originalContent) : null;
  return { exitCode, output: boundedOutput, sessionId, patch };
}

export async function validateTirionPatch(patch: string, expectedRelativePath: string, cwd: string): Promise<PatchValidation> {
  const normalizedTarget = expectedRelativePath.replaceAll("\\", "/");
  if (!normalizedTarget || normalizedTarget.startsWith("/") || normalizedTarget.split("/").includes("..") || forbiddenPath.test(normalizedTarget)) throw new Error("Target path is not eligible for automated repair.");
  const { oldPaths, newPaths } = patchPaths(patch);
  if (oldPaths.length !== 1 || newPaths.length !== 1 || oldPaths[0] !== normalizedTarget || newPaths[0] !== normalizedTarget) throw new Error("Tirion patch must modify exactly the requested existing source file.");
  if (/(new file mode|deleted file mode|rename from|rename to|GIT binary patch|Binary files)/i.test(patch)) throw new Error("File creation, deletion, rename, and binary patches are prohibited.");
  const addedLines = patch.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"));
  if (addedLines.some((line) => suppressionPattern.test(line))) throw new Error("Patch adds a prohibited finding suppression or quality-gate change.");
  if (!patch.startsWith("diff --git ") || !patch.includes("\n@@")) throw new Error("Tirion did not return a valid unified diff.");
  const root = resolve(cwd);
  const absoluteTarget = resolve(root, normalizedTarget);
  const rel = relative(root, absoluteTarget);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("Patch target escapes the repository root.");
  const patchId = randomUUID();
  const patchDir = resolve(config.dataDir, "patches");
  await mkdir(patchDir, { recursive: true });
  const patchPath = resolve(patchDir, `${patchId}.patch`);
  await writeFile(patchPath, patch, { mode: 0o600, flag: "wx" });
  try {
    await execFileAsync("git", ["apply", "--check", patchPath], { cwd: root, maxBuffer: 1024 * 1024 });
  } catch (error) {
    await unlink(patchPath).catch(() => undefined);
    const message = error instanceof Error ? error.message : "git apply validation failed";
    throw new Error(`Patch validation failed: ${message}`);
  }
  const additions = (patch.match(/^\+(?!\+).*/gm) || []).length;
  const deletions = (patch.match(/^-(?!-).*/gm) || []).length;
  if (additions + deletions > 120) throw new Error("Patch exceeds the 120-line change limit.");
  return { patchId, patchPath, targetPath: normalizedTarget, additions, deletions };
}


export interface WorktreeCheck { name: string; ok: boolean; output: string; }
export interface WorktreeResult {
  status: "tests_passed_waiting_for_sonar" | "verification_failed";
  branchName: string;
  worktreePath: string;
  checks: WorktreeCheck[];
  diffStat: string;
  diff: string;
}

export async function applyPatchInWorktree(patchId: string, patchPath: string, cwd: string, explicitApproval: boolean): Promise<WorktreeResult> {
  if (!explicitApproval) throw new Error("Explicit human approval is required before applying a patch.");
  if (!/^[0-9a-f-]{36}$/i.test(patchId)) throw new Error("Invalid patch identifier.");
  const root = resolve(cwd);
  const status = await execFileAsync("git", ["status", "--porcelain"], { cwd: root, maxBuffer: 1024 * 1024 });
  if (status.stdout.trim()) throw new Error("Main repository must be clean before creating a repair worktree. Commit or stash unrelated changes first.");
  const patchRoot = resolve(config.dataDir, "patches");
  const patchRelative = relative(patchRoot, resolve(patchPath));
  if (!patchRelative || patchRelative.startsWith("..") || isAbsolute(patchRelative) || !patchRelative.endsWith(".patch")) throw new Error("Patch file is outside the NightOps patch store.");
  const branchName = `nightops/repair/${patchId}`;
  const worktreePath = resolve(homedir(), ".cache", "nightops-ai", "worktrees", patchId);
  await mkdir(dirname(worktreePath), { recursive: true });
  await execFileAsync("git", ["worktree", "add", "-b", branchName, worktreePath, "HEAD"], { cwd: root, timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
  try {
    await symlink(resolve(root, "node_modules"), resolve(worktreePath, "node_modules"), "dir");
    await execFileAsync("git", ["apply", "--check", resolve(patchPath)], { cwd: worktreePath, maxBuffer: 2 * 1024 * 1024 });
    await execFileAsync("git", ["apply", resolve(patchPath)], { cwd: worktreePath, maxBuffer: 2 * 1024 * 1024 });
    await execFileAsync("git", ["diff", "--check"], { cwd: worktreePath, maxBuffer: 2 * 1024 * 1024 });
  } catch (error) {
    await execFileAsync("git", ["worktree", "remove", "--force", worktreePath], { cwd: root }).catch(() => undefined);
    await execFileAsync("git", ["branch", "-D", branchName], { cwd: root }).catch(() => undefined);
    throw error;
  }
  const checks: WorktreeCheck[] = [];
  for (const [name, args] of [["typecheck", ["run", "typecheck"]], ["tests", ["test"]], ["build", ["run", "build"]]] as const) {
    try {
      const result = await execFileAsync("npm", [...args], { cwd: worktreePath, timeout: 180000, maxBuffer: 5 * 1024 * 1024 });
      checks.push({ name, ok: true, output: `${result.stdout}${result.stderr}`.slice(-12000) });
    } catch (error) {
      const result = error as Error & { stdout?: string; stderr?: string };
      checks.push({ name, ok: false, output: `${result.stdout || ""}${result.stderr || result.message}`.slice(-12000) });
    }
  }
  const diffStat = (await execFileAsync("git", ["diff", "--stat"], { cwd: worktreePath, maxBuffer: 2 * 1024 * 1024 })).stdout;
  const diff = (await execFileAsync("git", ["diff", "--"], { cwd: worktreePath, maxBuffer: 2 * 1024 * 1024 })).stdout;
  return { status: checks.every((check) => check.ok) ? "tests_passed_waiting_for_sonar" : "verification_failed", branchName, worktreePath, checks, diffStat, diff: diff.slice(0, 40000) };
}
