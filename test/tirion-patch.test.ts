import { afterEach, describe, expect, it } from "vitest";
import { unlink } from "node:fs/promises";
import { buildPatchFromTirionOutput, extractUnifiedDiff, validateTirionPatch } from "../src/agents/tirion-engineer.js";
import { readFile } from "node:fs/promises";

const validPatch = [
  "diff --git a/test/fixtures/patch-target.ts b/test/fixtures/patch-target.ts",
  "--- a/test/fixtures/patch-target.ts",
  "+++ b/test/fixtures/patch-target.ts",
  "@@ -1 +1 @@",
  '-export const sample = "before";',
  '+export const sample = "after";'
].join("\n") + "\n";

const created: string[] = [];
afterEach(async () => { await Promise.all(created.splice(0).map((path) => unlink(path).catch(() => undefined))); });

describe("Tirion patch contract", () => {
  it("extracts a unified diff from a fenced Tirion response", () => {
    expect(extractUnifiedDiff(`Thinking\n\`\`\`diff\n${validPatch}\`\`\`\ntirion: completed`)).toBe(validPatch);
  });

  it("validates a single-file patch without applying it", async () => {
    const result = await validateTirionPatch(validPatch, "test/fixtures/patch-target.ts", process.cwd());
    created.push(result.patchPath);
    expect(result.targetPath).toBe("test/fixtures/patch-target.ts");
    expect(result.additions).toBe(1);
    expect(result.deletions).toBe(1);
  });

  it("converts Tirion search-replace operations into a validated unified diff", async () => {
    const original = await readFile("test/fixtures/patch-target.ts", "utf8");
    const output = `\`\`\`json\n${JSON.stringify({ name: "apply_patch", arguments: { operations: [{ kind: "search_replace", path: "test/fixtures/patch-target.ts", search: "\"before\"", replace: "\"after\"" }] }})}\n\`\`\``;
    const patch = await buildPatchFromTirionOutput(output, "test/fixtures/patch-target.ts", original);
    expect(patch).toContain("diff --git a/test/fixtures/patch-target.ts");
    const result = await validateTirionPatch(patch!, "test/fixtures/patch-target.ts", process.cwd());
    created.push(result.patchPath);
    expect(result.additions).toBe(1);
    expect(result.deletions).toBe(1);
  });

  it("rejects patches that add finding suppressions", async () => {
    const patch = validPatch.replace('+export const sample = "after";', '+// NOSONAR\n+export const sample = "after";');
    await expect(validateTirionPatch(patch, "test/fixtures/patch-target.ts", process.cwd())).rejects.toThrow(/suppression/);
  });

  it("rejects path traversal and unrelated file changes", async () => {
    await expect(validateTirionPatch(validPatch, "../.env", process.cwd())).rejects.toThrow(/Target path/);
    const multi = validPatch + validPatch.replaceAll("test/fixtures/patch-target.ts", "README.md");
    await expect(validateTirionPatch(multi, "test/fixtures/patch-target.ts", process.cwd())).rejects.toThrow(/exactly the requested/);
  });
});
