import type { ClassifiedIssue, SonarIssue } from "./types.js";

const severityScore: Record<SonarIssue["severity"], number> = {
  BLOCKER: 100, CRITICAL: 90, MAJOR: 55, MINOR: 25, INFO: 5
};

export function classifyIssue(issue: SonarIssue): ClassifiedIssue {
  const score = severityScore[issue.severity];
  const reasons: string[] = [];
  if (issue.severity === "BLOCKER" || issue.severity === "CRITICAL") {
    reasons.push("Critical severity requires human review.");
    return { issue, classification: "BLOCKED", score, reasons };
  }
  if (issue.type === "VULNERABILITY") {
    reasons.push("Security findings are never auto-modified.");
    return { issue, classification: "BLOCKED", score: Math.max(score, 85), reasons };
  }
  if (issue.type === "BUG" && issue.severity === "MAJOR") {
    reasons.push("Major bug fixes require human review.");
    return { issue, classification: "REVIEW", score, reasons };
  }
  if (issue.severity === "MINOR" || issue.severity === "INFO") {
    reasons.push("Low-severity code smell or issue may be considered for an isolated patch.");
    return { issue, classification: "SAFE", score, reasons };
  }
  reasons.push("Default-deny policy: issue is not in the low-risk allowlist.");
  return { issue, classification: "REVIEW", score, reasons };
}
