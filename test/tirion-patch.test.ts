import { afterEach, describe, expect, it } from "vitest";
import { unlink, writeFile, readFile, mkdir } from "node:fs/promises";
import { buildPatchFromTirionOutput, extractUnifiedDiff, validateTirionPatch } from "../src/agents/tirion-engineer.js";

const target = "test/fixtures/.patch-validation-target.ts";
const original = 'export const sample = "before";\n';
const validPatch = [
  `diff --git a/${target} b/${target}`,
  `--- a/${target}`,
  `+++ b/${target}`,
  "@@ -1 +1 @@",
  '-export const sample = "before";',
  '+export const sample = "after";'
].join("\n") + "\n";

const created: string[] = [];
async function createTarget() { await mkdir("test/fixtures", { recursive: true }); await writeFile(target, original, { mode: 0o600 }); created.push(target); }
afterEach(async () => { await Promise.all(created.splice(0).map((path) => unlink(path).catch(() => undefined))); });

describe("Tirion patch contract", () => {
  it("extracts a unified diff from a fenced Tirion response", () => {
    expect(extractUnifiedDiff(`Thinking\n\`\`\`diff\n${validPatch}\`\`\`\ntirion: completed`)).toBe(validPatch);
  });

  it("validates a single-file patch without applying it", async () => {
    await createTarget();
    const result = await validateTirionPatch(validPatch, target, process.cwd());
    created.push(result.patchPath);
    expect(result.targetPath).toBe(target);
    expect(result.additions).toBe(1);
    expect(result.deletions).toBe(1);
    expect(await readFile(target, "utf8")).toBe(original);
  });

  it("converts Tirion search-replace operations into a validated unified diff", async () => {
    await createTarget();
    const output = `\`\`\`json\n${JSON.stringify({ name: "apply_patch", arguments: { operations: [{ kind: "search_replace", path: target, search: '"before"', replace: '"after"' }] }})}\n\`\`\``;
    const patch = await buildPatchFromTirionOutput(output, target, original);
    expect(patch).toContain(`diff --git a/${target}`);
    const result = await validateTirionPatch(patch!, target, process.cwd());
    created.push(result.patchPath);
    expect(result.additions).toBe(1);
    expect(result.deletions).toBe(1);
  });

  it("rejects patches that add finding suppressions", async () => {
    await createTarget();
    const patch = validPatch.replace('+export const sample = "after";', '+// NOSONAR\n+export const sample = "after";');
    await expect(validateTirionPatch(patch, target, process.cwd())).rejects.toThrow(/suppression/);
  });

  it("rejects path traversal and unrelated file changes", async () => {
    await createTarget();
    await expect(validateTirionPatch(validPatch, "../.env", process.cwd())).rejects.toThrow(/Target path/);
    const multi = validPatch + validPatch.replaceAll(target, "README.md");
    await expect(validateTirionPatch(multi, target, process.cwd())).rejects.toThrow(/exactly the requested/);
  });
});
