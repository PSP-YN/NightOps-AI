export interface PromotionChecks {
  testsPassed: boolean;
  qualityGatePassed: boolean;
  diffReviewed: boolean;
  explicitApproval: boolean;
  containsSuppression: boolean;
  changesQualityGate: boolean;
  isDestructive: boolean;
}

export const immutablePolicy = Object.freeze({
  autoMerge: false,
  suppressFindings: false,
  changeQualityGate: false,
  destructiveCommands: false,
  maxFilesPerPatch: 3,
  maxChangedLines: 120
});

export function assertCanCreateDraftPullRequest(checks: PromotionChecks): void {
  if (!checks.testsPassed) throw new Error("Tests have not passed.");
  if (!checks.qualityGatePassed) throw new Error("SonarQube quality gate has not passed.");
  if (!checks.diffReviewed) throw new Error("Patch has not been reviewed.");
  if (!checks.explicitApproval) throw new Error("Human approval is required before opening a pull request.");
  if (checks.containsSuppression) throw new Error("Finding suppressions are prohibited.");
  if (checks.changesQualityGate) throw new Error("Changing the quality gate is prohibited.");
  if (checks.isDestructive) throw new Error("Destructive changes are prohibited.");
}
