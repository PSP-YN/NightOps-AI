# Risk Register — NightOps-AI

| ID | Risk | Severity | Mitigation |
|---|---|---|---|
| NO-R01 | Patch modifies user's dirty/untracked work | Critical | Snapshot/isolated worktree; exact pre/post integrity check. |
| NO-R02 | Model bypasses approval or invokes arbitrary tools | Critical | External deterministic policy; typed allowlist; approval bound to patch hash. |
| NO-R03 | Malicious repo content prompt-injects tool execution | High | Treat source/docs/issues as untrusted data; no instructions from repo content. |
| NO-R04 | Secrets or source code leak to hosted model/API | High | Default local processing; explicit opt-in, redaction and least privilege. |
| NO-R05 | Crash recovery repeats an unsafe command or patch | High | Durable job state, idempotency keys, cancellation and rollback. |
| NO-R06 | False-positive issue creates damaging fix | High | Human review, baseline tests, independent validation and confidence abstention. |
| NO-R07 | Draft PR token is over-privileged | Medium/High | Least-scope GitHub app/token, repository selection and no auto-merge. |
| NO-R08 | Model or tool dependency unavailable/costly | Medium | Adapter abstraction, local fallback and per-job cost telemetry. |
| NO-R09 | Enterprise buyer does not trust agent | High | Auditable benchmark, private deployment and paid design partners. |

Risk ratings are preliminary; no runtime test was executed.