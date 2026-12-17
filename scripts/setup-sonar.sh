#!/usr/bin/env bash
set -euo pipefail
umask 077

REPO="PSP-YN/NightOps-AI"

if ! command -v gh >/dev/null 2>&1; then
  echo "GitHub CLI (gh) is required." >&2
  exit 1
fi
gh auth status >/dev/null

read -r -p "SonarQube Cloud organization key: " SONAR_ORGANIZATION
read -r -p "SonarQube Cloud project key: " SONAR_PROJECT_KEY
read -r -s -p "SonarQube Cloud user token (input hidden): " SONAR_TOKEN
printf '\n'

if [[ -z "$SONAR_ORGANIZATION" || -z "$SONAR_PROJECT_KEY" || -z "$SONAR_TOKEN" ]]; then
  echo "Organization, project key, and token are all required." >&2
  exit 1
fi

export SONAR_ORGANIZATION SONAR_PROJECT_KEY SONAR_TOKEN
python3 - <<'PY'
import os
from pathlib import Path

path = Path(".env")
updates = {
    "SONAR_URL": "https://sonarcloud.io",
    "SONAR_ORGANIZATION": os.environ["SONAR_ORGANIZATION"],
    "SONAR_PROJECT_KEY": os.environ["SONAR_PROJECT_KEY"],
    "SONAR_TOKEN": os.environ["SONAR_TOKEN"],
}
existing = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
kept = []
for line in existing:
    key = line.partition("=")[0].strip()
    if key not in updates:
        kept.append(line)
kept.extend(f"{key}={value}" for key, value in updates.items())
path.write_text("\n".join(kept) + "\n", encoding="utf-8")
os.chmod(path, 0o600)
PY

gh variable set SONAR_ORGANIZATION --repo "$REPO" --body "$SONAR_ORGANIZATION"
gh variable set SONAR_PROJECT_KEY --repo "$REPO" --body "$SONAR_PROJECT_KEY"
printf '%s' "$SONAR_TOKEN" | gh secret set SONAR_TOKEN --repo "$REPO"
unset SONAR_TOKEN

gh workflow run sonarcloud.yml --repo "$REPO"

echo "SonarQube Cloud settings saved locally and in GitHub. Sonar analysis was triggered; the token was not printed."
