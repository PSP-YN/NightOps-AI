import { afterEach, describe, expect, it } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "../src/infra/config.js";
import { applyPatchInWorktree, buildPatchFromTirionOutput, runTirionTask, validateTirionPatch } from "../src/agents/tirion-engineer.js";

let temp = "";
const oldBin = config.tirionBin;
const oldDataDir = config.dataDir;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  config.tirionBin = oldBin; config.dataDir = oldDataDir;
  await Promise.all(cleanup.splice(0).map((fn) => fn().catch(() => undefined)));
  if (temp) await rm(temp, { recursive: true, force: true });
});

const target = "src/value.txt";
const original = "before\n";
const replacementPayload = (path = target, search = "before", replace = "after") => ({ name: "apply_patch", arguments: { operations: [{ kind: "search_replace", path, search, replace }] } });

describe("Tirion output handling", () => {
  it("runs the Tirion CLI and converts a structured operation into a validated diff", async () => {
    temp = await mkdtemp(join(tmpdir(), "nightops-tirion-cli-"));
    const script = join(temp, "tirion-fake.sh");
    const output = `\`\`\`json\n${JSON.stringify(replacementPayload())}\n\`\`\`\ntirion: session sess_fake123\n`;
    await writeFile(script, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(output)});\n`, { mode: 0o700 }); await chmod(script, 0o700);
    config.tirionBin = script; config.dataDir = join(temp, "data");
    const result = await runTirionTask("test task", process.cwd(), target, original);
    expect(result.exitCode).toBe(0);
    expect(result.sessionId).toBe("sess_fake123");
    expect(result.patch).toContain(`diff --git a/${target}`);
  });

  it("returns a non-zero CLI result without a patch and rejects a missing executable", async () => {
    temp = await mkdtemp(join(tmpdir(), "nightops-tirion-fail-"));
    const script = join(temp, "tirion-fail.sh"); await writeFile(script, "#!/bin/sh\necho failed\nexit 7\n", { mode: 0o700 }); await chmod(script, 0o700);
    config.tirionBin = script;
    const failed = await runTirionTask("task", process.cwd(), target, original);
    expect(failed.exitCode).toBe(7); expect(failed.patch).toBeNull(); expect(failed.output).toContain("failed");
    config.tirionBin = join(temp, "missing-binary");
    await expect(runTirionTask("task", process.cwd(), target, original)).rejects.toThrow();
  });

  it("rejects unsupported, ambiguous, malformed, and unsafe model operations", async () => {
    expect(await buildPatchFromTirionOutput("NO_SAFE_PATCH", target, original)).toBeNull();
    expect(await buildPatchFromTirionOutput("not json", target, original)).toBeNull();
    expect(await buildPatchFromTirionOutput(JSON.stringify({ name: "write_file", arguments: {} }), target, original)).toBeNull();
    expect(await buildPatchFromTirionOutput(JSON.stringify({ name: "apply_patch", arguments: { operations: [replacementPayload().arguments.operations[0], replacementPayload().arguments.operations[0]] } }), target, original)).toBeNull();
    expect(await buildPatchFromTirionOutput(JSON.stringify(replacementPayload("other.ts")), target, original)).toBeNull();
    expect(await buildPatchFromTirionOutput(JSON.stringify(replacementPayload(target, "missing", "after")), target, original)).toBeNull();
    expect(await buildPatchFromTirionOutput(JSON.stringify(replacementPayload(target, "before", "after")), target, "before before\n")).toBeNull();
  });
});

describe("isolated worktree patch application", () => {
  it("requires approval, a valid id, and a patch stored inside NightOps", async () => {
    temp = await mkdtemp(join(tmpdir(), "nightops-worktree-guards-"));
    config.dataDir = join(temp, "nightops-data"); await mkdir(join(config.dataDir, "patches"), { recursive: true });
    const repo = join(temp, "repo"); await mkdir(repo); await writeFile(join(repo, ".gitignore"), "node_modules\n"); await writeFile(join(repo, "README.md"), "fixture\n");
    execFileSync("git", ["init", "-q"], { cwd: repo }); execFileSync("git", ["add", "."], { cwd: repo }); execFileSync("git", ["-c", "user.name=NightOps Test", "-c", "user.email=nightops-test@example.invalid", "commit", "-m", "fixture"], { cwd: repo, stdio: "ignore" });
    await expect(applyPatchInWorktree("bad", "/tmp/no.patch", repo, false)).rejects.toThrow(/approval/);
    await expect(applyPatchInWorktree("bad", "/tmp/no.patch", repo, true)).rejects.toThrow(/identifier/);
    await expect(applyPatchInWorktree("123e4567-e89b-42d3-a456-426614174000", "/tmp/outside.patch", repo, true)).rejects.toThrow(/outside/);
  });

  it("applies a validated patch in a clean worktree and runs all three checks", async () => {
    temp = await mkdtemp(join(tmpdir(), "nightops-worktree-success-"));
    config.dataDir = join(temp, "nightops-data"); await mkdir(join(config.dataDir, "patches"), { recursive: true });
    const repo = join(temp, "repo"); await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(join(repo, "src/value.txt"), original);
    await writeFile(join(repo, ".gitignore"), "node_modules\n");
    await writeFile(join(repo, "package.json"), JSON.stringify({ name: "worktree-check", version: "1.0.0", scripts: { typecheck: 'node -e "process.exit(0)"' , test: 'node -e "process.exit(0)"' , build: 'node -e "process.exit(0)"' } }));
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["-c", "user.name=NightOps Test", "-c", "user.email=nightops-test@example.invalid", "commit", "-m", "fixture"], { cwd: repo, stdio: "ignore" });
    await symlink(resolve(process.cwd(), "node_modules"), join(repo, "node_modules"), "dir");
    const patch = [
      `diff --git a/${target} b/${target}`, `--- a/${target}`, `+++ b/${target}`, "@@ -1 +1 @@", "-before", "+after"
    ].join("\n") + "\n";
    const validation = await validateTirionPatch(patch, target, repo);
    let result: Awaited<ReturnType<typeof applyPatchInWorktree>> | undefined;
    try {
      result = await applyPatchInWorktree(validation.patchId, validation.patchPath, repo, true);
      expect(result.status, JSON.stringify(result.checks)).toBe("tests_passed_waiting_for_sonar");
      expect(result.checks.map((check) => check.ok)).toEqual([true, true, true]);
      expect(result.diff).toContain("+after");
      expect(await readFile(join(result.worktreePath, target), "utf8")).toBe("after\n");
    } finally {
      if (result) { execFileSync("git", ["worktree", "remove", "--force", result.worktreePath], { cwd: repo, stdio: "ignore" }); execFileSync("git", ["branch", "-D", result.branchName], { cwd: repo, stdio: "ignore" }); }
      await unlink(validation.patchPath).catch(() => undefined);
    }
  });

  it("cleans up a candidate worktree when git rejects the patch", async () => {
    temp = await mkdtemp(join(tmpdir(), "nightops-worktree-invalid-"));
    config.dataDir = join(temp, "nightops-data"); await mkdir(join(config.dataDir, "patches"), { recursive: true });
    const repo = join(temp, "repo"); await mkdir(join(repo, "src"), { recursive: true }); await writeFile(join(repo, "src/value.txt"), original); await writeFile(join(repo, ".gitignore"), "node_modules\n");
    await writeFile(join(repo, "package.json"), JSON.stringify({ name: "worktree-invalid", version: "1.0.0", scripts: { typecheck: 'node -e "process.exit(0)"' , test: 'node -e "process.exit(0)"' , build: 'node -e "process.exit(0)"' } }));
    execFileSync("git", ["init", "-q"], { cwd: repo }); execFileSync("git", ["add", "."], { cwd: repo }); execFileSync("git", ["-c", "user.name=NightOps Test", "-c", "user.email=nightops-test@example.invalid", "commit", "-m", "fixture"], { cwd: repo, stdio: "ignore" });
    await symlink(resolve(process.cwd(), "node_modules"), join(repo, "node_modules"), "dir");
    const patchId = randomUUID(); const patchPath = join(config.dataDir, "patches", `${patchId}.patch`); await writeFile(patchPath, "not a git patch\n");
    await expect(applyPatchInWorktree(patchId, patchPath, repo, true)).rejects.toThrow();
    expect(execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: repo, encoding: "utf8" })).not.toContain(patchId);
    expect(execFileSync("git", ["branch", "--list", `nightops/repair/${patchId}`], { cwd: repo, encoding: "utf8" })).toBe("");
  });
});
