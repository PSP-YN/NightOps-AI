import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const settingsPath = join(homedir(), ".tirion", "config", "user-settings.toml");
const profileMarker = "[config_sets.nightops.model_profiles.nightops-coder]";
const configSet = `\n# NightOps AI: isolated local coding profile. Does not change Tirion's default roles.\n[config_sets.nightops.model_profiles.nightops-coder]\nprovider_profile = "ollama"\nbase_model = "qwen2.5-coder:7b"\nmax_output_tokens = 2500\nparallel_tool_calls = false\n\n[config_sets.nightops.roles]\nask = "nightops-coder"\nbuild = "nightops-coder"\n\n[config_sets.nightops.provider_profiles.ollama]\nnum_ctx = 16384\nkeep_alive = "5m"\n`;

await mkdir(dirname(settingsPath), { recursive: true });
let current = "";
try { current = await readFile(settingsPath, "utf8"); } catch { /* first Tirion configuration */ }
if (current.includes(profileMarker)) {
  process.stdout.write("Tirion NightOps config set already exists; no changes made.\n");
  process.exit(0);
}
if (current.includes("[config_sets.nightops")) {
  throw new Error("A different config_sets.nightops entry already exists. Review user-settings.toml manually; nothing was changed.");
}
if (current) await copyFile(settingsPath, `${settingsPath}.nightops-backup-${randomUUID()}`);
await writeFile(settingsPath, `${current.trimEnd()}\n${configSet}`, { mode: 0o600 });
await chmod(settingsPath, 0o600);
process.stdout.write("Added isolated Tirion config set 'nightops'. Existing default roles and model profiles were not changed.\n");
