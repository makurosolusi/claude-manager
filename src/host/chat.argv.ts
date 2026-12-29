import { isAbsolute } from "node:path";
import { CliError } from "../cli.error.ts";
import { ROLE_EFFORTS } from "../config/config.roles.ts";
import type { PermissionMode } from "../policy/policy.types.ts";
import { PERMISSION_ARGV } from "./chat.permission.ts";
import { checkSessionName } from "./session.name.ts";

/** The agent name of a plain Claude chat: the CLI starts with no `--agent`, so no manager prompt. */
export const PLAIN_AGENT = "claude";

/** Flags every chat child gets (verified against claude 2.1.332, spike F2). */
export const CHAT_BASE_ARGV = [
  "-p",
  "--verbose",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--include-partial-messages",
  "--replay-user-messages",
  // Longer words between two tool calls come as a thinking block, which the default display empties (managers/said.blocks.ts).
  "--thinking-display",
  "summarized",
] as const;

/** Inputs for one chat child's argv. `id` is the new session id (`new`) or the one to resume/fork. */
export interface ChatArgvOptions {
  id: string;
  mode: "new" | "resume" | "fork";
  /**
   * `fork` only: the branch's own session id. Claude accepts `--session-id` next to `--resume` only with
   * `--fork-session` (checked on the installed CLI), so the fork's id is ours from the start, not read back from init.
   */
  forkId?: string;
  agent?: string;
  model?: string;
  effort?: string;
  settingsJson?: string;
  mcpConfig?: string;
  addDirs?: string[];
  /** The claude-manager mod dir (`modSpawnExtras`), passed as `--plugin-dir`; absolute. */
  pluginDir?: string;
  permissionMode?: PermissionMode;
  /** `--name`: the session's display name (session.name.ts); the caller leaves it out on a resume, so an owner rename stays. */
  name?: string;
}

/** An absolute plugin dir, so the value can never be read as a flag. */
export function checkPluginDir(v: string): void {
  if (!isAbsolute(v) || v.includes("\0")) throw new CliError(`invalid plugin dir ${JSON.stringify(v)}: expected an absolute path`, 1, "invalid");
}

/** Agent and model names: no leading dash, so a value can never be read as a flag. */
const NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

function checkName(what: "agent" | "model", v: string): void {
  if (!NAME_RE.test(v) || v.startsWith("-")) throw new CliError(`invalid ${what} ${JSON.stringify(v)}: use letters, digits and _ . : - (max 64), not starting with -`, 1, "invalid");
}

/**
 * Builds the `claude` arguments (without the binary) for a chat-mode child (spec §5.1). Pure. 400 on a bad agent, model or name.
 * Values stay separate argv entries (the spike verified that form, not `--agent=<v>`); validation keeps them from being flags.
 */
export function chatArgv(o: ChatArgvOptions): string[] {
  if (o.agent) checkName("agent", o.agent);
  if (o.model) checkName("model", o.model);
  if (o.effort && !ROLE_EFFORTS.includes(o.effort)) throw new CliError(`invalid effort ${JSON.stringify(o.effort)}: use one of ${ROLE_EFFORTS.join(", ")}`, 1, "invalid");
  if (o.pluginDir) checkPluginDir(o.pluginDir);
  if (o.name !== undefined) checkSessionName(o.name);
  const out: string[] = [...CHAT_BASE_ARGV];
  if (o.mode === "new") out.push("--session-id", o.id);
  else out.push("--resume", o.id);
  if (o.mode === "fork") out.push("--fork-session", ...(o.forkId ? ["--session-id", o.forkId] : []));
  if (o.agent && o.agent !== PLAIN_AGENT) out.push("--agent", o.agent);
  if (o.name !== undefined) out.push("--name", o.name);
  if (o.model) out.push("--model", o.model);
  if (o.effort) out.push("--effort", o.effort);
  if (o.mcpConfig) out.push("--mcp-config", o.mcpConfig);
  out.push(...PERMISSION_ARGV, ...(o.permissionMode ? ["--permission-mode", o.permissionMode] : []));
  if (o.settingsJson) out.push("--settings", o.settingsJson);
  for (const d of o.addDirs ?? []) out.push("--add-dir", d);
  if (o.pluginDir) out.push("--plugin-dir", o.pluginDir);
  return out;
}
