# Technical Architecture — NightOps-AI

## Recommended architecture

```mermaid
flowchart TD
  Dev[Engineer] --> UI[Local-first desktop/CLI UI]
  UI --> SNAP[Read-only repository snapshot]
  SNAP --> FIND[Static analysis / SonarQube adapters]
  FIND --> POLICY[Deterministic risk and scope policy]
  POLICY --> PLAN[Local planner / model advisor]
  PLAN --> DIFF[Proposed patch in isolated worktree]
  DIFF --> VERIFY[Diff allowlist and static validation]
  VERIFY --> TEST[Tests / security regression]
  TEST --> REVIEW[Human approval bound to patch hash]
  REVIEW --> APPLY[Apply / create draft PR]
  APPLY --> LOG[Append-only evidence and audit log]
```

## Architecture requirements

- Local-first mode should not require external source-code upload; any cloud/planner integration must be explicit opt-in.
- Repository snapshots and worktrees must not overwrite the user's active branch or dirty state.
- Deterministic policy gates decide which actions are permitted; LLM output is untrusted advice.
- Patch approval must bind to an exact diff hash and immutable repository/branch/commit context.
- Command execution must use typed task contracts, allowlisted commands, timeouts and clean process-tree termination.
- Draft PR creation must use least-privilege GitHub scope and never auto-merge.
- Store audit records locally with clear retention/export and tamper evidence.

A modular local agent plus adapters is preferable to microservices for the current scope.