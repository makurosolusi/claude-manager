import type { RemoteClaudeResult } from "../../claude/claude.remotes.ts";
import type { ClaudeStatus } from "../../host/claude.version.host.ts";
import { fmtRelative } from "./format.ts";
import { call } from "./managers.client.ts";
import { VERSION_SAY } from "./claude.connection.words.ts";

// The host's Claude Code check (Settings › Claude, the banner's Re-check) and the owner's update on the remotes.

export const CLAUDE_VERSION_API = "/api/claude/version";
export const CLAUDE_RECHECK_VERB = "claude.recheck";

/** Reads the path and version again now; the banner clears or changes by the pushed health. */
export const recheckClaude = () => call<ClaudeStatus>("POST", `${CLAUDE_VERSION_API}/recheck`, {});
export const CLAUDE_NEWEST_UNDO_VERB = "claude.newest.undo";
/** PATH's Claude Code runs again instead of the newer one the app picked. */
export const undoNewestClaude = () => call<ClaudeStatus>("POST", `${CLAUDE_VERSION_API}/undo-newest`, {});
/** Runs `nodes claude-update` on every registered remote (owner only, from this computer). */
export const updateClaudeOnRemotes = () => call<{ results: RemoteClaudeResult[] }>("POST", "/api/claude/remotes/update", {});

export const CLAUDE_HOST_DOWN_TEXT = VERSION_SAY("en").hostDown;
/** The GET reply while the host is down: the server answers 200 `{ hostDown: true, ... }` to a read (api.routes hostDownOk). */
export type ClaudeVersionReply = ClaudeStatus | { hostDown: true; error?: string };
export type ClaudeVersionView = { kind: "status"; status: ClaudeStatus } | { kind: "host-down" };
/** The GET reply as the card reads it: the status, or host-down instead of a status without installs. */
export const claudeVersionView = (reply: ClaudeVersionReply): ClaudeVersionView =>
  "hostDown" in reply && reply.hostDown === true ? { kind: "host-down" } : { kind: "status", status: reply as ClaudeStatus };

/** "Last checked 2m ago", or "Not checked yet". */
export const checkedText = (at: string | null | undefined, now: number = Date.now()): string => (at ? VERSION_SAY().checked(fmtRelative(at, now)) : VERSION_SAY().notChecked);

const METHOD_TEXT: Record<string, string> = { npm: "npm", brew: "Homebrew" };
/** How an install was made, as the owner reads it; null when unknown (the line then leaves it out). */
export const methodText = (m: string | null | undefined): string | null => (!m || m === "unknown" ? null : m === "native" ? VERSION_SAY().native : METHOD_TEXT[m] ?? m);
/** "2.1.345 · Homebrew", or just the version when the installer is unknown. */
export const versionLine = (version: string | null | undefined, m: string | null | undefined, unknownVersion = "unknown"): string =>
  [version ?? unknownVersion, methodText(m)].filter(Boolean).join(" · ");
