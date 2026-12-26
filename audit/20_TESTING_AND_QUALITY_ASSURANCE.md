# Testing and Quality Assurance — NightOps-AI

## Test status

No tests, build or integration workflow was executed in this audit. README claims are not reproduced results.

## Required safety/regression matrix

1. Start with dirty working tree, staged changes and untracked files; confirm exact preservation.
2. Run analysis against a snapshot and prove no write to active worktree.
3. Inject malicious repository content attempting prompt injection/tool calls.
4. Attempt out-of-scope path modifications and arbitrary shell command; reject.
5. Use invalid/partial diff and wrong base commit; reject.
6. Cancel during subprocess and verify descendants terminate.
7. Crash/restart at every job stage and verify safe idempotent recovery.
8. Require explicit approval for exact patch hash; change patch after approval and require new approval.
9. Test failure/timeout; rollback leaves repository at known state.
10. Run baseline and post-patch tests; report skipped/failed separately.
11. Test credential redaction, private model option and network-off mode.
12. Test draft PR with least-privilege token and never merge automatically.

Acceptance should include measured accepted-fix rate and regression rate over an independently labelled issue set.