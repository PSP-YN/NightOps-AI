# Feature Inventory — NightOps-AI

| Feature | Evidence category | Status | Needed proof |
|---|---|---|---|
| Local project/repository analysis | README and repo structure | PARTIALLY IMPLEMENTED | Verify clone/worktree boundary and dirty-tree protection. |
| SonarQube findings ingestion | README | PARTIALLY IMPLEMENTED / UNVERIFIED | Validate API auth, pagination, rule/version mapping and stale issue handling. |
| Risk classification | README | UNVERIFIED | Independently assess classification correctness and false severity. |
| Planner second opinion | README | UNVERIFIED | Prompt/model contract, provenance and abstention tests. |
| Patch proposal | README | PARTIALLY IMPLEMENTED | Exact diff scope, parsing and patch verification. |
| Human approval gate | Product positioning | DESIGNED / MUST VERIFY | Prove no patch can bypass explicit approval. |
| Branch analysis | README marks in progress | INCOMPLETE | Isolated branch/worktree and recovery tests. |
| Draft pull request | README marks in progress | INCOMPLETE | OAuth scope, branch protection and PR body evidence. |
| Unattended recovery | README marks in progress | INCOMPLETE | Crash/restart/job recovery and clean cancellation. |
| Audit log | Product positioning | UNVERIFIED | Tamper resistance, actor/job linkage and retention. |

A feature is not treated as complete merely because a module or button exists.