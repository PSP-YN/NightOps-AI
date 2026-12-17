import { describe, expect, it } from "vitest";
import { classifyIssue } from "../src/domain/risk.js";
import { assertCanCreateDraftPullRequest } from "../src/domain/safety.js";
import type { SonarIssue } from "../src/domain/types.js";

const issue = (overrides: Partial<SonarIssue> = {}): SonarIssue => ({ key: "issue-1", rule: "typescript:S123", severity: "MINOR", type: "CODE_SMELL", message: "Example", component: "app:src/a.ts", project: "app", ...overrides });

describe("risk classification", () => {
  it("allows only low-severity non-security candidates", () => expect(classifyIssue(issue()).classification).toBe("SAFE"));
  it("blocks critical findings", () => expect(classifyIssue(issue({ severity: "CRITICAL" })).classification).toBe("BLOCKED"));
  it("blocks all vulnerabilities", () => expect(classifyIssue(issue({ type: "VULNERABILITY", severity: "MINOR" })).classification).toBe("BLOCKED"));
  it("routes major bugs to review", () => expect(classifyIssue(issue({ type: "BUG", severity: "MAJOR" })).classification).toBe("REVIEW"));
});

describe("promotion guard", () => {
  const valid = { testsPassed: true, qualityGatePassed: true, diffReviewed: true, explicitApproval: true, containsSuppression: false, changesQualityGate: false, isDestructive: false };
  it("requires every check", () => expect(() => assertCanCreateDraftPullRequest({ ...valid, explicitApproval: false })).toThrow(/Human approval/));
  it("never permits suppression", () => expect(() => assertCanCreateDraftPullRequest({ ...valid, containsSuppression: true })).toThrow(/prohibited/));
  it("accepts a fully verified, approved patch", () => expect(() => assertCanCreateDraftPullRequest(valid)).not.toThrow());
});
