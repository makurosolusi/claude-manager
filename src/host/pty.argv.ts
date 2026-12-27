import { CliError } from "../cli.error.ts";
import type { PermissionMode } from "../policy/policy.types.ts";
import { chatArgv, PLAIN_AGENT } from "./chat.argv.ts";

/** Inputs for an interactive (terminal) claude child. `id` is the new session id (`new`) or the one to resume. */
export interface PtyArgvOptions {
  id: string;
  mode: "new" | "resume";
  agent: string;
  model?: string;
  effort?: string;
  mcpConfig?: string;
  addDirs?: string[];
  settingsJson?: string;
  /** The claude-manager mod dir, passed as `--plugin-dir`; absolute. */
  pluginDir?: string;
  /** The active preset's mode; undefined = Manual. */
  permissionMode?: PermissionMode;
  /** `--name`: the session's display name (session.name.ts); the caller leaves it out on a resume, so an owner rename stays. */
  name?: string;
}

/** A non-UUID `--resume` opens the interactive picker and never exits (spike S7), so the id must be a UUID. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Builds the interactive `claude` arguments (without the binary): no `-p`, no stream-json, no permission prompt tool.
 * Pure. Throws a CliError on a bad id, agent, model or name.
 */
export function ptyArgv(o: PtyArgvOptions): string[] {
  if (!UUID_RE.test(o.id)) throw new CliError(`invalid session id ${JSON.stringify(o.id)}: expected a UUID`, 1, "invalid");
  // chatArgv is pure and validates agent and model with the same rules; its output is discarded.
  chatArgv({ id: o.id, mode: "new", agent: o.agent, model: o.model, effort: o.effort, pluginDir: o.pluginDir, name: o.name });
  const out = o.mode === "new" ? ["--session-id", o.id] : ["--resume", o.id];
  // Without a preset: Manual. The TUI's own default is auto mode, whose prompts are few, so little reaches the relay (spike §3.1.8).
  if (o.agent !== PLAIN_AGENT) out.push("--agent", o.agent);
  if (o.name !== undefined) out.push("--name", o.name);
  out.push("--permission-mode", o.permissionMode ?? "default");
  if (o.model) out.push("--model", o.model);
  if (o.effort) out.push("--effort", o.effort);
  if (o.mcpConfig) out.push("--mcp-config", o.mcpConfig);
  if (o.settingsJson) out.push("--settings", o.settingsJson);
  for (const d of o.addDirs ?? []) out.push("--add-dir", d);
  if (o.pluginDir) out.push("--plugin-dir", o.pluginDir);
  return out;
}
