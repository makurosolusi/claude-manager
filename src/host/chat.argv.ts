import { PERMISSION_ARGV } from "./chat.permission.ts";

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
  settingsJson?: string;
  mcpConfig?: string;
  addDirs?: string[];
}

/** Builds the `claude` arguments (without the binary) for a chat-mode child (spec §5.1). Pure. */
export function chatArgv(o: ChatArgvOptions): string[] {
  const out: string[] = [...CHAT_BASE_ARGV];
  if (o.mode === "new") out.push("--session-id", o.id);
  else out.push("--resume", o.id);
  if (o.mode === "fork") out.push("--fork-session", ...(o.forkId ? ["--session-id", o.forkId] : []));
  if (o.agent) out.push("--agent", o.agent);
  if (o.model) out.push("--model", o.model);
  if (o.mcpConfig) out.push("--mcp-config", o.mcpConfig);
  out.push(...PERMISSION_ARGV);
  if (o.settingsJson) out.push("--settings", o.settingsJson);
  for (const d of o.addDirs ?? []) out.push("--add-dir", d);
  return out;
}
