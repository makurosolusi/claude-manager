import { useState } from "react";
import type { HookRow } from "../../server/claude.types.ts";
import { ClaudeList, type ClaudeListItem } from "@/components/claude.list.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { UI_ICON } from "@/lib/icon.map.ts";
import { basenameArgs, humanize } from "@/lib/claude.text.ts";
import { matchesQuery } from "@/lib/claude.params.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

export const MANAGED_TITLE = "Safety checks by claude-manager";
export const MANAGED_NOTE = "Kept by claude-manager to check tools before they run and to pause work in sleep mode.";
export const OWN_HOOKS = "Your own hooks";
export const NO_MATCHES = "No matches. Clear the search.";

/** When each hook event fires, in plain words (sentence case is added where it starts a line). */
const EVENT_TEXT: Record<string, string> = {
  PreToolUse: "before each tool", PostToolUse: "after each tool", PostToolUseFailure: "after a tool fails", PostToolBatch: "after a batch of tools",
  UserPromptSubmit: "when you send a message", SessionStart: "when a session starts", SessionEnd: "when a session ends",
  Stop: "when Claude finishes a reply", StopFailure: "when a reply fails", SubagentStart: "when a helper agent starts", SubagentStop: "when a helper agent finishes",
  Notification: "when Claude sends a notice", PreCompact: "before the chat is compacted", PostCompact: "after the chat is compacted",
  PermissionRequest: "when Claude asks for permission", Elicitation: "when Claude asks you for input", ElicitationResult: "after you answer Claude's question",
  TeammateIdle: "when a teammate agent goes idle", TaskCompleted: "when a task is done", InstructionsLoaded: "when instructions are loaded",
  ConfigChange: "when settings change", WorktreeCreate: "when a worktree is made", WorktreeRemove: "when a worktree is removed", Setup: "during setup",
};
/** Matcher words in plain words: tool names by kind, session-start sources by moment. */
const MATCH_TEXT: Record<string, string> = {
  Read: "file reading", Grep: "file reading", Glob: "file reading", LS: "file reading", NotebookRead: "file reading",
  Edit: "file editing", Write: "file editing", MultiEdit: "file editing", NotebookEdit: "file editing",
  Bash: "shell commands", BashOutput: "shell commands", KillShell: "shell commands", WebFetch: "web", WebSearch: "web",
  Task: "helper agents", Agent: "helper agents", TodoWrite: "to-do list",
  startup: "first starts", resume: "resumed sessions", clear: "after clearing", compact: "after compacting",
};
/** Most matcher words a title names before "and others". */
const MATCH_MAX = 3;
/** claude-manager's own hook subcommands, by what they do for the owner. */
const OURS_TEXT: [string, string][] = [["hook pre-tool-use", "Safety check"], ["hook sleep", "Sleep mode check"]];
/** Launchers skipped when naming the program a hook runs. */
const LAUNCHERS = new Set(["bun", "bunx", "node", "npx", "deno", "sh", "bash", "zsh", "python", "python3", "env", "exec"]);
/** First words of an inline shell script: they name no program. */
const SHELL_WORDS = new Set(["if", "then", "for", "while", "until", "case", "do", "test", "[", "[[", "{", "(", "!", "eval", "source", ".", "set", "export", "cd", "echo", "printf", "true", "false", "cat", "read"]);
/** Home folders that hold many apps' files, so they name no owner. */
const SHARED_DIRS = new Set(["local", "config", "cache", "bin", "npm", "bun", "nvm", "cargo", "deno", "claude", "claude-manager"]);

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** The tools or moments a matcher limits a hook to, in plain words; null for every tool (no matcher or `*`). */
export function matcherText(matcher: string | null): string | null {
  if (!matcher || matcher === "*" || matcher === ".*") return null;
  const words = [...new Set((matcher.match(/mcp__\w+|[A-Za-z]\w*/g) ?? []).map((w) => (w.startsWith("mcp__") ? "MCP" : MATCH_TEXT[w] ?? w)))];
  if (!words.length) return "some tools";
  return words.length > MATCH_MAX ? `${words.slice(0, MATCH_MAX).join(", ")} and others` : words.join(", ");
}

/** When the hook fires, plus the tools it is limited to in plain words (never the raw pattern). */
export function eventText(h: Pick<HookRow, "event" | "matcher">): string {
  const when = EVENT_TEXT[h.event] ?? `when "${humanize(h.event).toLowerCase()}" happens`;
  const only = matcherText(h.matcher);
  return only ? `${when}: ${only} only` : when;
}

/** The program a command runs: its first word after env assignments and launchers, without its folder. */
export function programOf(command: string): string {
  const words = basenameArgs(command).split(/\s+/).map((w) => w.replace(/^["']|["']$/g, "")).filter(Boolean);
  return words.find((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) && !LAUNCHERS.has(w)) ?? words[0] ?? "";
}

/** The app a command belongs to: an `X.app` bundle or its own home folder (`~/.orca/…`), else the program it runs; null when unknown. */
export function appOf(command: string): string | null {
  const bundle = command.match(/([A-Za-z][\w -]*)\.app\//)?.[1];
  if (bundle) return bundle;
  const dir = [...command.matchAll(/(?:~|\$HOME|\$\{HOME\})\/\.([a-z][\w-]*)\//g)].map((m) => m[1]!).find((d) => !SHARED_DIRS.has(d));
  if (dir) return cap(dir);
  const p = programOf(command);
  return p && !SHELL_WORDS.has(p) && /^[\w.-]+$/.test(p) ? p : null;
}

/** Who the hook belongs to, as a group name: claude-manager, a plugin, an app, or the owner's own. */
export function hookOwner(h: Pick<HookRow, "ours" | "type" | "summary" | "detail" | "plugin">): string {
  if (h.ours) return MANAGED_TITLE;
  if (h.plugin) return `From the ${h.plugin.split("@")[0]} plugin`;
  const app = h.type === "command" ? appOf(h.detail || h.summary) : null;
  return app ? `From ${app}` : OWN_HOOKS;
}

/** What one hook does, in plain words: claude-manager's own checks by name, else whose script it runs. */
export function hookPurpose(h: Pick<HookRow, "ours" | "type" | "summary" | "detail" | "plugin">): string {
  if (h.ours) return OURS_TEXT.find(([tail]) => h.detail.includes(tail))?.[1] ?? "Check";
  if (h.type !== "command") return `${humanize(h.type)} hook`;
  const owner = hookOwner(h);
  return owner === OWN_HOOKS ? "Your script" : `Script ${owner.charAt(0).toLowerCase()}${owner.slice(1)}`;
}

/** One plain sentence: what the hook does and when, e.g. "Safety check before each tool". */
export const hookSummary = (h: HookRow): string => `${hookPurpose(h)} ${eventText(h)}`;

/** Hooks whose event (raw or plain), matcher, command, owner or source contain every word of `q`. */
export const filterHooks = (hooks: HookRow[], q: string): HookRow[] =>
  hooks.filter((h) => matchesQuery(q, h.event, eventText(h), hookOwner(h), h.matcher, h.summary, h.scope, h.plugin));

/** Rows grouped by who they are from (one app's script on many events is one group), in first-seen order. */
export const groupByOwner = (hooks: HookRow[]): [string, HookRow[]][] => [...Map.groupBy(hooks, hookOwner)];

/** The group's one-line summary: "Runs at 16 moments, such as before each tool and after each tool." */
export function groupNote(hooks: HookRow[]): string {
  const moments = [...new Set(hooks.map(eventText))];
  return moments.length === 1 ? `Runs ${moments[0]}.` : `Runs at ${moments.length} moments, such as ${moments.slice(0, 2).join(" and ")}.`;
}

/** "Show command" toggle under a row name; opens the full masked command in a code block. */
function HookDetail({ detail }: { detail: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-11 text-xs text-foreground underline-offset-2 hover:underline md:min-h-0">
        {open ? "Hide command" : "Show command"}
      </button>
      {open && <pre className="max-h-60 max-w-full overflow-auto rounded-sm bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-all text-foreground">{detail}</pre>}
    </div>
  );
}

/**
 * One hook as a list row: when it fires in plain words (inside an owner group) or the whole sentence (`full`), the
 * command behind "Show command", and a Remove button only for removable rows when writing is allowed.
 */
export function hookItem(h: HookRow, o: { readOnly: boolean; busy: boolean; onAskRemove: (h: HookRow) => void; full?: boolean }): ClaudeListItem {
  const name = cap(o.full ? hookSummary(h) : eventText(h));
  const canRemove = !o.readOnly && h.removable;
  return {
    id: `${h.scope}:${h.plugin ?? ""}:${h.event}:${h.group}:${h.index}`,
    name,
    meta: h.detail ? <HookDetail detail={h.detail} /> : null,
    status: h.scope !== "user" && !h.ours ? <SourceBadge scope={h.scope} /> : undefined,
    actions: canRemove
      ? <Button size="xs" variant="outline" aria-label={`Remove hook: ${hookSummary(h)}`} disabled={o.busy} onClick={() => o.onAskRemove(h)} className={TAP}>Remove</Button>
      : undefined,
  };
}

/** A group named after a program ("From jcode") gets one line saying what that means; plugin and own groups need none. */
export function ownerNote(owner: string): string | null {
  const app = owner.match(/^From (?!the )(.+)$/)?.[1];
  return app ? `Added by ${app}, a program on this computer; you didn't add it here.` : null;
}

/** One owner heading, its one-line summary, and the moments it runs at. */
export function HookGroup({ owner, hooks, ...o }: { owner: string; hooks: HookRow[]; readOnly: boolean; busy: boolean; onAskRemove: (h: HookRow) => void }) {
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="text-sm font-medium break-words">{owner} <span className="font-normal text-muted-foreground">({hooks.length})</span></h3>
      {ownerNote(owner) && <p className="text-xs text-muted-foreground">{ownerNote(owner)}</p>}
      <p className="text-xs text-muted-foreground">{groupNote(hooks)}</p>
      <ClaudeList heading="h4" label={`${owner} hooks`} items={hooks.map((h) => hookItem(h, o))} />
    </section>
  );
}

/** claude-manager's own hooks: collapsed, read-only, one row per distinct check and moment, with the way to change them. */
export function ManagedHooks({ hooks }: { hooks: HookRow[] }) {
  const rows = [...Map.groupBy(hooks, hookSummary).values()].map((same) => {
    const item = hookItem(same[0]!, { readOnly: true, busy: false, onAskRemove: () => {}, full: true });
    return same.length > 1 ? { ...item, name: `${item.name} (${same.length})` } : item;
  });
  return (
    <details className="group min-w-0 rounded-md border p-3">
      <summary className="flex min-h-11 cursor-pointer items-center gap-1.5 text-sm font-medium md:min-h-0">
        <UI_ICON.collapsed aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />{MANAGED_TITLE} ({hooks.length})
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">{MANAGED_NOTE}</p>
        <a href={settingsHref("protection")} className="w-fit rounded-sm text-sm underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:py-3">Change in Protection settings</a>
        <ClaudeList heading="h4" label={MANAGED_TITLE} items={rows} />
      </div>
    </details>
  );
}

/** "17 hooks": the one count the Hooks tab and the Settings tab both show. */
export const hookCount = (n: number): string => `${n} hook${n === 1 ? "" : "s"}`;

/** Hooks grouped by who they are from, then claude-manager's own group. Hook-free apart from the row toggles. */
export function HooksList({ hooks, readOnly, busy = false, onAskRemove }: { hooks: HookRow[]; readOnly: boolean; busy?: boolean; onAskRemove: (h: HookRow) => void }) {
  const mine = hooks.filter((h) => !h.ours);
  const ours = hooks.filter((h) => h.ours);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {groupByOwner(mine).map(([owner, rows]) => <HookGroup key={owner} owner={owner} hooks={rows} readOnly={readOnly} busy={busy} onAskRemove={onAskRemove} />)}
      {ours.length > 0 && <ManagedHooks hooks={ours} />}
    </div>
  );
}
