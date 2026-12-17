import type { ClassifiedIssue, RunSummary } from "../domain/types.js";
import { immutablePolicy } from "../domain/safety.js";

export interface MorningReport {
  run: RunSummary;
  findings: ClassifiedIssue[];
  qualityGate: { status: string; conditions: Array<{ metricKey?: string; status?: string; actualValue?: string; errorThreshold?: string }> };
  policy: typeof immutablePolicy;
  generatedAt: string;
}

export function buildMorningReport(input: Omit<MorningReport, "policy" | "generatedAt">): MorningReport {
  return { ...input, generatedAt: new Date().toISOString(), policy: immutablePolicy };
}

export function renderMorningReportMarkdown(report: MorningReport): string {
  const lines = [
    `# NightOps Morning Report`, ``, `- Run: ${report.run.id}`, `- Status: ${report.run.status}`,
    `- Started: ${report.run.startedAt}`, `- Finished: ${report.run.finishedAt || "in progress"}`,
    `- Findings: ${report.run.discovered} total (${report.run.safe} safe, ${report.run.review} review, ${report.run.blocked} blocked)`,
    `- Quality gate: ${report.qualityGate.status}`, ``, `## Safety policy`,
    `- Auto-merge: ${report.policy.autoMerge ? "enabled" : "disabled"}`,
    `- Suppression: ${report.policy.suppressFindings ? "allowed" : "prohibited"}`,
    `- Quality-gate modification: ${report.policy.changeQualityGate ? "allowed" : "prohibited"}`, ``, `## Findings`
  ];
  for (const finding of report.findings) lines.push(`- **${finding.classification}** ${finding.issue.key} (${finding.issue.severity}/${finding.issue.type}): ${finding.issue.message}`);
  if (!report.findings.length) lines.push("- No findings were returned by SonarQube.");
  lines.push("", "## Quality-gate conditions");
  for (const condition of report.qualityGate.conditions) lines.push(`- ${condition.metricKey || "condition"}: ${condition.status || "UNKNOWN"} (actual ${condition.actualValue || "n/a"}; threshold ${condition.errorThreshold || "n/a"})`);
  lines.push("", "This report records observed results only. It does not claim that a fix or pull request was completed unless evidence is attached.");
  return lines.join("\n");
}
