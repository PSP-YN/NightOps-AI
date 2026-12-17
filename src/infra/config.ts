import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

export function loadEnvFile(path = resolve(process.cwd(), ".env")): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index < 1) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
    if (!process.env[key]) process.env[key] = value;
  }
}

loadEnvFile();

export const config = {
  host: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 3210),
  sonarUrl: (process.env.SONAR_URL || "https://sonarcloud.io").replace(/\/$/, ""),
  sonarOrganization: process.env.SONAR_ORGANIZATION || "",
  sonarProjectKey: process.env.SONAR_PROJECT_KEY || "",
  sonarToken: process.env.SONAR_TOKEN || "",
  githubRepository: process.env.GITHUB_REPOSITORY || "PSP-YN/NightOps-AI",
  omegaModel: process.env.OMEGA_MODEL || "qwen3:4b",
  ollamaHost: process.env.OLLAMA_HOST || "http://127.0.0.1:11434",
  tirionBin: process.env.TIRION_BIN || "tirion",
  tirionConfigSet: process.env.TIRION_CONFIG_SET || "nightops",
  dataDir: resolve(process.cwd(), process.env.NIGHTOPS_DATA_DIR || ".nightops")
};

export function publicConfig() {
  return {
    host: config.host, port: config.port, sonarUrl: config.sonarUrl,
    sonarOrganization: config.sonarOrganization, sonarProjectKey: config.sonarProjectKey,
    sonarConfigured: Boolean(config.sonarToken && config.sonarProjectKey),
    githubRepository: config.githubRepository, omegaModel: config.omegaModel,
    ollamaHost: config.ollamaHost, tirionBin: config.tirionBin
  };
}
