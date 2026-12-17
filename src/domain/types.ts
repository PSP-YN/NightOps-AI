export type Severity = "BLOCKER" | "CRITICAL" | "MAJOR" | "MINOR" | "INFO";
export type IssueType = "BUG" | "VULNERABILITY" | "CODE_SMELL";
export type RiskClass = "SAFE" | "REVIEW" | "BLOCKED";

export interface SonarIssue {
  key: string;
  rule: string;
  severity: Severity;
  type: IssueType;
  message: string;
  component: string;
  project: string;
  line?: number;
  status?: string;
}

export interface ClassifiedIssue {
  issue: SonarIssue;
  classification: RiskClass;
  score: number;
  reasons: string[];
}

export interface RunSummary {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed" | "needs_review";
  startedAt: string;
  finishedAt?: string;
  discovered: number;
  safe: number;
  review: number;
  blocked: number;
  message?: string;
}
