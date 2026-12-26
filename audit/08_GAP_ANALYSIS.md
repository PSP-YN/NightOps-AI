# Gap Analysis — NightOps-AI

## P0 — Preservation and execution safety

- **NO-P0-01:** Protect dirty working trees and untracked files; all analysis/patches must use a snapshot or isolated Git worktree.
- **NO-P0-02:** Enforce an immutable approval boundary outside the model/planner. Tool execution must verify approved patch hash, repository, branch and allowed paths.
- **NO-P0-03:** Restrict command execution to an explicit allowlist, time/resource limits and network policy. Never allow model-provided arbitrary shell commands.
- **NO-P0-04:** Ensure cancellation kills child processes and removes/marks partial work; recovery must not resume an unknown command or reapply an ambiguous patch.
- **NO-P0-05:** Protect repository credentials and SonarQube/GitHub tokens; use least scope and redact logs.

## P1 — Correctness and auditability

- Classify severity using a transparent rule map and evidence; model opinions must not override deterministic policy.
- Preserve source finding, file/line, rule/version, commit SHA, patch diff, tests and approval actor.
- Validate exact patch applicability and reject out-of-scope file changes.
- Run baseline tests before patch, after patch and relevant security regression.
- Add failure states for no fix, ambiguous fix, partial patch, test timeout and rollback.
- Branch analysis, draft PR and unattended recovery are documented incomplete paths; complete only with isolation evidence.

## P2 — Enterprise adoption

- Support per-repository policy, private model endpoints, SSO, team audit and usage metrics only after a paid design partner.
- Measure accepted-fix rate, false-fix rate, regressions, developer time saved and cost per issue.
- Avoid expanding into a generic AI coding IDE or autonomous software team.