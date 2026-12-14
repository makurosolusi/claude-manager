import type { RemoteClaudeResult } from "../../claude/claude.remotes.ts";
import type { ClaudeStatus } from "../../host/claude.version.host.ts";
import { fmtRelative } from "./format.ts";
import { call } from "./managers.client.ts";

// The host's Claude Code check (Settings › Claude, the banner's Re-check) and the owner's update on the remotes.

export const CLAUDE_VERSION_API = "/api/claude/version";
export const CLAUDE_RECHECK_VERB = "claude.recheck";

/** Reads the path and version again now; the banner clears or changes by the pushed health. */
export const recheckClaude = () => call<ClaudeStatus>("POST", `${CLAUDE_VERSION_API}/recheck`, {});
/** Runs `nodes claude-update` on every registered remote (owner only, from this computer). */
export const updateClaudeOnRemotes = () => call<{ results: RemoteClaudeResult[] }>("POST", "/api/claude/remotes/update", {});

/** "Last checked 2m ago", or "Not checked yet". */
export const checkedText = (at: string | null | undefined, now: number = Date.now()): string => (at ? `Last checked ${fmtRelative(at, now)}` : "Not checked yet");

const METHOD_TEXT: Record<string, string> = { native: "native installer", npm: "npm", brew: "Homebrew", unknown: "unknown installer" };
/** How an install was made, as the owner reads it. */
export const methodText = (m: string | null | undefined): string => METHOD_TEXT[m ?? "unknown"] ?? m ?? "unknown installer";
