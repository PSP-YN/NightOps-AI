import { describe, expect, it } from "vitest";
import { buildMorningReport, renderMorningReportMarkdown } from "../src/report/morning-report.js";
import { classifyIssue } from "../src/domain/risk.js";
import type { RunSummary, SonarIssue } from "../src/domain/types.js";

const run: RunSummary = { id: "run-1", status: "succeeded", startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T01:00:00.000Z", discovered: 1, safe: 1, review: 0, blocked: 0 };
const issue: SonarIssue = { key: "issue-1", rule: "ts:S100", severity: "MINOR", type: "CODE_SMELL", message: "Reduce complexity", component: "proj:src/a.ts", project: "proj" };

describe("morning report", () => {
  it("builds a report with immutable policy and renders findings and gate conditions", () => {
    const report = buildMorningReport({ run, findings: [classifyIssue(issue)], qualityGate: { status: "OK", conditions: [{ metricKey: "new_coverage", status: "OK", actualValue: "90", errorThreshold: "80" }] } });
    expect(new Date(report.generatedAt).toISOString()).toBe(report.generatedAt);
    expect(report.policy.autoMerge).toBe(false);
    const markdown = renderMorningReportMarkdown(report);
    expect(markdown).toContain("NightOps Morning Report");
    expect(markdown).toContain("issue-1");
    expect(markdown).toContain("new_coverage");
    expect(markdown).toContain("not claim that a fix");
  });

  it("renders empty findings and missing gate condition values honestly", () => {
    const report = buildMorningReport({ run: { ...run, discovered: 0, safe: 0 }, findings: [], qualityGate: { status: "UNKNOWN", conditions: [{}] } });
    const markdown = renderMorningReportMarkdown(report);
    expect(markdown).toContain("No findings were returned");
    expect(markdown).toContain("condition: UNKNOWN (actual n/a; threshold n/a)");
  });
});
