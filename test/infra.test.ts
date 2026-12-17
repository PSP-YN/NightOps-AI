import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuditLog } from "../src/infra/audit-log.js";
import { loadEnvFile, publicConfig } from "../src/infra/config.js";

const tempDirs: string[] = [];
async function tempDir() { const dir = await mkdtemp(join(tmpdir(), "nightops-test-")); tempDirs.push(dir); return dir; }
afterEach(async () => { await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe("AuditLog", () => {
  it("appends durable JSONL events and reads them in order", async () => {
    const dir = await tempDir(); const path = join(dir, "nested", "audit.jsonl"); const log = new AuditLog(path);
    const first = { id: "1", at: "2026-01-01T00:00:00.000Z", runId: "r1", phase: "scan", status: "started" as const, details: { source: "test" } };
    const second = { ...first, id: "2", status: "completed" as const };
    await log.append(first); await log.append(second);
    expect(await log.list()).toEqual([first, second]);
    expect(await log.list(1)).toEqual([second]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await readFile(path, "utf8")).trim().split("\n")).toHaveLength(2);
  });

  it("skips malformed lines and returns an empty list for missing files", async () => {
    const dir = await tempDir(); const path = join(dir, "audit.jsonl");
    const valid = { id: "1", at: "now", runId: "r", phase: "scan", status: "failed", details: {} };
    await writeFile(path, `not-json\n${JSON.stringify(valid)}\n{broken\n`);
    expect(await new AuditLog(path).list()).toEqual([valid]);
    expect(await new AuditLog(join(dir, "missing.jsonl")).list()).toEqual([]);
  });
});

describe("environment configuration", () => {
  const keys = ["NIGHTOPS_TEST_HOST", "NIGHTOPS_TEST_QUOTED", "NIGHTOPS_TEST_EXISTING"];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  afterEach(() => { for (const key of keys) { const value = previous.get(key); if (value === undefined) delete process.env[key]; else process.env[key] = value; } });

  it("loads valid key-value pairs, strips quotes, skips comments and preserves existing variables", async () => {
    const dir = await tempDir(); const path = join(dir, ".env");
    await writeFile(path, "# comment\n\nNIGHTOPS_TEST_HOST=127.0.0.2\nNIGHTOPS_TEST_QUOTED='hello world'\nINVALID_LINE\nNIGHTOPS_TEST_EXISTING=file-value\n");
    delete process.env.NIGHTOPS_TEST_HOST; delete process.env.NIGHTOPS_TEST_QUOTED; process.env.NIGHTOPS_TEST_EXISTING = "already-set";
    loadEnvFile(path);
    expect(process.env.NIGHTOPS_TEST_HOST).toBe("127.0.0.2");
    expect(process.env.NIGHTOPS_TEST_QUOTED).toBe("hello world");
    expect(process.env.NIGHTOPS_TEST_EXISTING).toBe("already-set");
  });

  it("ignores a missing env file and never exposes the Sonar token", () => {
    expect(() => loadEnvFile("/tmp/nightops-no-such-env-file")).not.toThrow();
    const safe = publicConfig() as Record<string, unknown>;
    expect(typeof safe.sonarConfigured).toBe("boolean");
    expect(safe).not.toHaveProperty("sonarToken");
  });
});
