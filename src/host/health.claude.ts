import { dirname } from "node:path";
import { shadowFix } from "../claude/claude.installs.ts";
import type { ClaudeNewest } from "../claude/claude.newest.ts";
import { CLAUDE_TESTED_FLOOR, versionBelow, versionRule } from "../claude/claude.versions.ts";
import type { ClaudeInstallFact } from "./health.context.ts";
import type { HealthContext, Warning } from "./health.ts";
import type { ManagerRecord } from "./host.types.ts";

// The Claude Code warnings of one chat, each with its exact fix: the host's binary is too old (Update), the version could
// not be read (Re-check), an older install shadows a newer one on PATH (which one wins and how to fix it), or this chat's
// child still runs a version older than the installed one (Restart this chat; it also restarts by itself when idle).

/** What the host knows about its Claude Code beyond the version (claude.version.host.ts). */
export interface ClaudeHealthFacts {
  path: string | null;
  checkedAt: string | null;
  readError: string | null;
  installs: ClaudeInstallFact[];
  newest?: ClaudeNewest | null;
}

export const CLAUDE_RECHECK_VERB = "claude.recheck";
export const CLAUDE_NEWEST_UNDO_VERB = "claude.newest.undo";
/** Not a host verb: the dashboard links it to Settings › Claude. */
export const CLAUDE_PAGE_VERB = "claude.page";
/** Restarts the chat's child on the same session once quiet (manager.connection.ts `restartWhenIdle`). */
const RESTART_VERB = "connection.restart";

/** How long after a newer version is picked the line with Undo is shown; the choice itself stays. */
export const CLAUDE_NEWEST_LINE_MS = 24 * 60 * 60_000;

const act = (label: string, verb: string) => ({ label, verb, args: {} });

/** Claude Code warnings for `rec`; none from a version older than the last check. */
export function claudeHealth(rec: ManagerRecord, ctx: HealthContext, platform: string = process.platform): Warning[] {
  const c = ctx.claude;
  const where = { claude: { path: c?.path ?? null, checkedAt: c?.checkedAt ?? null } };
  const v = ctx.claudeVersion;
  if (c?.readError) {
    return [{ code: "claude-version-unknown", severity: "warn", message: `Could not read the Claude Code version: ${c.readError}`, facts: { why: c.readError }, primaryAction: act("Re-check", CLAUDE_RECHECK_VERB), ...where }];
  }
  const out: Warning[] = [];
  const rule = versionRule(v, platform);
  if (v !== null && rule) {
    const message = rule.level === "error" ? `Claude Code ${v} is too old: ${rule.why}. Update it to keep working.` : `Claude Code ${v} is older than the tested ${CLAUDE_TESTED_FLOOR}: ${rule.why}. Work goes on.`;
    out.push({ code: "claude-outdated", severity: rule.level, message, facts: { version: v, tested: CLAUDE_TESTED_FLOOR, broken: rule.level === "error", below: rule.below /* which rule: the page has its reason */ }, primaryAction: act("Update Claude Code", "claude.update"), ...where });
  }
  const winner = c?.installs.find((i) => i.wins);
  const newer = winner?.version ? c!.installs.filter((i) => !i.wins && i.version && versionBelow(winner.version!, i.version)).sort((a, b) => (versionBelow(a.version!, b.version!) ? 1 : -1))[0] : undefined;
  const picked = c?.newest && "path" in c.newest && c.newest.path === winner?.path ? c.newest : null;
  if (picked?.at && ctx.now - Date.parse(picked.at) < CLAUDE_NEWEST_LINE_MS) {
    const message = `Chats run Claude Code ${winner!.version}, the newest on this computer; the one on PATH is ${picked.fromVersion ?? "not starting"}.`;
    out.push({ code: "claude-newest", severity: "info", message, facts: { version: winner!.version, from: picked.fromVersion }, primaryAction: act("Undo", CLAUDE_NEWEST_UNDO_VERB), ...where });
  }
  // After Undo the newer one is passed over on purpose: nothing to fix.
  if (winner && newer && !(c?.newest && "off" in c.newest)) {
    const fix = shadowFix(winner, newer);
    const facts = {
      used: winner.path, usedVersion: winner.version, usedDir: dirname(winner.path), newer: newer.path, newerVersion: newer.version, newerDir: dirname(newer.path),
      /** The command that takes the older one away; null: its file is removed by hand. */
      uninstall: winner.method === "npm" || winner.method === "brew" ? /, or (\S+ uninstall [^,]+),/.exec(fix)?.[1] ?? null : null,
    };
    out.push({ code: "claude-shadowed", severity: "warn", message: `Chats run ${winner.path} (${winner.version}), but ${newer.path} is newer (${newer.version}). ${fix}`, facts, primaryAction: act("Open Claude settings", CLAUDE_PAGE_VERB), ...where });
  }
  if (childOld(rec, v)) {
    out.push({ code: "claude-child-old", severity: "info", message: `This chat still runs Claude Code ${rec.claudeVersion}; ${v} is installed. It restarts on ${v} by itself when idle.`, facts: { runs: rec.claudeVersion ?? null, installed: v }, primaryAction: act("Restart this chat", RESTART_VERB), ...where });
  }
  return out;
}

/** A running chat child whose init reported a version older than `installed` (a terminal child reports none). */
export const childOld = (rec: ManagerRecord, installed: string | null): boolean =>
  rec.mode === "chat" && rec.pid !== null && !!rec.claudeVersion && installed !== null && versionBelow(rec.claudeVersion, installed);
