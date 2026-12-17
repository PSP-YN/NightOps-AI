# NightOps AI

NightOps AI is a local-first, auditable software-maintenance crew. It reads SonarQube Cloud findings, applies a conservative risk policy, asks an Omega agent for a second planning opinion, and uses Tirion to propose isolated source patches. Every proposed patch is checked with `git apply --check` and restricted to the finding's source file. A proposal is never applied automatically.

## Current implementation

- Local HTTP dashboard and JSON API, bound to `127.0.0.1` by default.
- SonarQube Cloud issue retrieval with pagination and quality-gate status.
- Deterministic default-deny risk classification. Security vulnerabilities and critical findings are blocked from automated modification.
- Omega planner using a local Ollama model and Omega's durable run store. A deterministic policy remains authoritative if model output is invalid or unsafe.
- Tirion patch generation through a dedicated local coding profile. Proposed patches are constrained to one existing source file, checked for suppressions and quality-gate changes, limited to 120 changed lines, and validated with `git apply --check`.
- Append-only, fsync-backed JSONL audit events.
- Morning report in JSON or Markdown.
- Immutable safety rules: no auto-merge, no finding suppression, no quality-gate weakening, no destructive commands.

Patch proposals are not applied automatically. A user-approved action creates a separate local Git worktree and runs typecheck, tests, and build there. The main branch remains untouched. Sonar branch analysis, gated draft-PR creation, and the six-hour unattended recovery run are still in progress.

## Requirements

- Node.js 24 or newer and npm
- Tirion CLI
- Ollama with the local models below
- SonarQube Cloud project and token for live scans

## Local models

```bash
ollama pull qwen3:4b
ollama pull qwen2.5-coder:7b
```

Omega uses `qwen3:4b` for conservative planning. Tirion uses `qwen2.5-coder:7b` through a dedicated config set. Both models run locally; no paid model API is required.

## Setup

```bash
git clone https://github.com/PSP-YN/NightOps-AI.git
cd NightOps-AI
npm install
npm run setup:tirion
cp .env.example .env
chmod 600 .env
$EDITOR .env
npm run dev
```

`npm run setup:tirion` adds an isolated `nightops` config set to `~/.tirion/config/user-settings.toml`. It creates a backup before editing and does not change Tirion's default model profile or roles. The app invokes this config set explicitly.

Open `http://127.0.0.1:3210`. Set `SONAR_URL`, `SONAR_TOKEN`, and `SONAR_PROJECT_KEY` in `.env` before starting a live scan. Never commit `.env` or paste its contents into chat.

## Configuration

| Variable | Purpose | Default |
|---|---|---|
| `HOST` | Bind address | `127.0.0.1` |
| `PORT` | Dashboard/API port | `3210` |
| `SONAR_URL` | SonarQube Cloud base URL | `https://sonarcloud.io` |
| `SONAR_TOKEN` | SonarQube user token | unset |
| `SONAR_PROJECT_KEY` | Project key to scan | unset |
| `GITHUB_REPOSITORY` | Repository for the future review workflow | `PSP-YN/NightOps-AI` |
| `OLLAMA_HOST` | Local Ollama host | `http://127.0.0.1:11434` |
| `OMEGA_MODEL` | Omega planner model | `qwen3:4b` |
| `TIRION_BIN` | Tirion executable | `tirion` |
| `TIRION_CONFIG_SET` | Tirion local coding profile | `nightops` |

## Development checks

```bash
npm run typecheck
npm test
npm run build
npm audit
```

## Six-hour unattended run

After SonarQube Cloud is configured and the laptop is plugged into AC power, run `npm run overnight`. The runner starts a local-only dashboard server, resumes stale Omega jobs, then performs a real Sonar scan every 10 minutes for six hours by default. It may ask Tirion to propose at most one patch per cycle for a SAFE finding; it never applies patches, commits, pushes, opens PRs, or merges automatically.

The runner uses `systemd-inhibit` to block automatic sleep, stores its deadline/checkpoint in `.nightops/overnight-state.json`, and appends real cycle events to `.nightops/overnight-events.jsonl`. If the process or laptop stops, rerunning `npm run overnight` resumes the existing run when its deadline has not passed. A stale Omega job is reclaimed after the configured 30-second stale threshold. Do not delete `.nightops` during the run.

Optional local overrides: `NIGHTOPS_DURATION_MS`, `NIGHTOPS_INTERVAL_MS`, `NIGHTOPS_MAX_REPAIRS_PER_CYCLE`, and `NIGHTOPS_DATA_DIR`. The dashboard URL is also written to `.nightops/overnight-dashboard-url.txt` while the run is active. These change scheduling limits, not SonarQube quality-gate conditions.

## GitHub quality checks

The CI workflow runs typecheck, all tests, coverage thresholds, production build, and `npm audit`. The SonarQube Cloud workflow runs only after these repository settings exist:

- Repository variable `SONAR_ORGANIZATION`
- Repository variable `SONAR_PROJECT_KEY`
- Repository secret `SONAR_TOKEN`

The scanner waits for the existing SonarQube Cloud quality gate. No quality-gate condition is changed or excluded. Create/import the GitHub repository in SonarQube Cloud, keep the default quality gate unchanged, generate a user token, then run `npm run setup:sonar` from this repository. The setup script prompts for the organization and project keys, hides token input, stores the token in the ignored local `.env`, and configures the matching GitHub repository variables/secret without printing the token. Until configured, the Sonar workflow is intentionally skipped.

## Safety model

NightOps is intentionally review-first. Critical findings and all security vulnerabilities are blocked from automatic modification. Major bugs are routed to review. Only low-severity non-security findings are candidates for a Tirion patch. Patch generation does not modify source files. Applying a proposal requires an explicit user action and creates a separate local branch/worktree; it never edits the main worktree or pushes changes. A draft pull request remains blocked until the isolated patch passes tests, the unchanged SonarQube quality gate passes, and a human explicitly approves publication. The quality gate is never modified or weakened.

## Evidence and local data

Run state and audit evidence are written under `.nightops/`, which is ignored by Git. Audit events are append-only and flushed to disk. Omega durable run records are stored separately by Omega. Local model traffic stays on the configured Ollama host.

## License

MIT.
