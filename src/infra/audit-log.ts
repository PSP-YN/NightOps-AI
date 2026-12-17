import { mkdir, open, readFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface AuditEvent {
  id: string;
  at: string;
  runId: string;
  phase: string;
  status: "started" | "completed" | "failed" | "rejected" | "recovered";
  details: Record<string, unknown>;
}

export class AuditLog {
  constructor(private readonly filePath: string) {}

  async append(event: AuditEvent): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const file = await open(this.filePath, "a", 0o600);
    try {
      await file.write(`${JSON.stringify(event)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  async list(limit = 200): Promise<AuditEvent[]> {
    try {
      const content = await readFile(this.filePath, "utf8");
      return content.split(/\r?\n/).filter(Boolean).slice(-limit).flatMap((line) => {
        try { return [JSON.parse(line) as AuditEvent]; } catch { return []; }
      });
    } catch { return []; }
  }
}
