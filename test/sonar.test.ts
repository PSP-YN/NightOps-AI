import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SonarClient } from "../src/integrations/sonar.js";

let fetchMock: ReturnType<typeof vi.fn>;
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("SonarClient", () => {
  it("retrieves and maps issue pages with authenticated requests", async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({ key: `issue-${i}`, rule: "ts:S100", severity: "MINOR", type: "CODE_SMELL", message: "Avoid this", component: "proj:src/file.ts", project: "proj", line: i + 1, status: "OPEN" }));
    const secondPage = [{ key: "issue-100", rule: "ts:S200", severity: "INFO", type: "BUG", message: "One more", component: "proj:src/other.ts", project: "proj" }];
    fetchMock.mockResolvedValueOnce(response({ issues: firstPage, paging: { total: 101 } })).mockResolvedValueOnce(response({ issues: secondPage, paging: { total: 101 } }));
    const issues = await new SonarClient("https://sonar.test", "secret-token").getIssues("proj");
    expect(issues).toHaveLength(101);
    expect(issues[0]).toMatchObject({ key: "issue-0", severity: "MINOR", type: "CODE_SMELL", line: 1, status: "OPEN" });
    expect(issues[100]).toMatchObject({ key: "issue-100", severity: "INFO", type: "BUG" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URL(url).searchParams.get("p")).toBe("1");
    expect(options.headers).toMatchObject({ Authorization: `Basic ${Buffer.from("secret-token:").toString("base64")}`, Accept: "application/json" });
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get("p")).toBe("2");
  });

  it("stops pagination when the page is short and handles absent issue fields", async () => {
    fetchMock.mockResolvedValueOnce(response({ issues: [{ key: "minimal" }] }));
    const issues = await new SonarClient("https://sonar.test", "token").getIssues("proj");
    expect(issues).toEqual([{ key: "minimal", rule: "", severity: "INFO", type: "CODE_SMELL", message: "", component: "", project: "proj" }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns quality gate status and includes a branch parameter", async () => {
    fetchMock.mockResolvedValueOnce(response({ projectStatus: { status: "OK", conditions: [{ metricKey: "new_coverage", status: "OK", actualValue: "92", errorThreshold: "80" }] } }));
    const gate = await new SonarClient("https://sonar.test", "token").getQualityGate("proj", "nightops/repair");
    expect(gate).toEqual({ status: "OK", conditions: [{ metricKey: "new_coverage", status: "OK", actualValue: "92", errorThreshold: "80" }] });
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get("branch")).toBe("nightops/repair");
  });

  it("returns UNKNOWN when the response has no project status", async () => {
    fetchMock.mockResolvedValueOnce(response({}));
    expect(await new SonarClient("https://sonar.test", "token").getQualityGate("proj")).toEqual({ status: "UNKNOWN", conditions: [] });
  });

  it("rejects missing credentials, project keys, and non-success responses", async () => {
    await expect(new SonarClient("https://sonar.test", "").getIssues("proj")).rejects.toThrow(/SONAR_TOKEN/);
    await expect(new SonarClient("https://sonar.test", "token").getIssues("")).rejects.toThrow(/SONAR_PROJECT_KEY/);
    await expect(new SonarClient("https://sonar.test", "token").getQualityGate("")).rejects.toThrow(/SONAR_PROJECT_KEY/);
    fetchMock.mockResolvedValueOnce(response({}, 401));
    await expect(new SonarClient("https://sonar.test", "token").getIssues("proj")).rejects.toThrow(/401/);
  });
});
