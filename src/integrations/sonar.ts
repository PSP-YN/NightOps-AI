import { config } from "../infra/config.js";
import type { SonarIssue } from "../domain/types.js";

interface SonarIssuesResponse { issues?: Array<Record<string, unknown>>; total?: number; paging?: { total?: number }; }
interface SonarGateResponse { projectStatus?: { status?: string; conditions?: Array<{ status?: string; metricKey?: string; actualValue?: string; errorThreshold?: string }> }; }

function authHeader(token: string): string {
  return `Basic ${Buffer.from(`${token}:`).toString("base64")}`;
}

export class SonarClient {
  constructor(private readonly baseUrl = config.sonarUrl, private readonly token = config.sonarToken) {}

  private async request<T>(path: string): Promise<T> {
    if (!this.token) throw new Error("SONAR_TOKEN is not configured.");
    const response = await fetch(`${this.baseUrl}${path}`, { headers: { Authorization: authHeader(this.token), Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`SonarQube request failed (${response.status}).`);
    return await response.json() as T;
  }

  async getIssues(projectKey = config.sonarProjectKey): Promise<SonarIssue[]> {
    if (!projectKey) throw new Error("SONAR_PROJECT_KEY is not configured.");
    const rawIssues: Array<Record<string, unknown>> = [];
    const pageSize = 100;
    const maxPages = 20;
    for (let page = 1; page <= maxPages; page += 1) {
      const params = new URLSearchParams({ componentKeys: projectKey, ps: String(pageSize), p: String(page), resolved: "false", types: "BUG,VULNERABILITY,CODE_SMELL" });
      const result = await this.request<SonarIssuesResponse>(`/api/issues/search?${params}`);
      const pageIssues = result.issues || [];
      rawIssues.push(...pageIssues);
      const total = result.paging?.total ?? result.total ?? rawIssues.length;
      if (rawIssues.length >= total || pageIssues.length < pageSize) break;
    }
    return rawIssues.map((raw) => ({
      key: String(raw.key || ""), rule: String(raw.rule || ""), severity: String(raw.severity || "INFO").toUpperCase() as SonarIssue["severity"],
      type: String(raw.type || "CODE_SMELL").toUpperCase() as SonarIssue["type"], message: String(raw.message || ""),
      component: String(raw.component || ""), project: String(raw.project || projectKey),
      ...(typeof raw.line === "number" ? { line: raw.line } : {}), ...(typeof raw.status === "string" ? { status: raw.status } : {})
    }));
  }

  async getQualityGate(projectKey = config.sonarProjectKey, branch?: string): Promise<{ status: string; conditions: Array<{ metricKey?: string; status?: string; actualValue?: string; errorThreshold?: string }> }> {
    if (!projectKey) throw new Error("SONAR_PROJECT_KEY is not configured.");
    const params = new URLSearchParams({ projectKey });
    if (branch) params.set("branch", branch);
    const result = await this.request<SonarGateResponse>(`/api/qualitygates/project_status?${params}`);
    return { status: result.projectStatus?.status || "UNKNOWN", conditions: result.projectStatus?.conditions || [] };
  }
}
