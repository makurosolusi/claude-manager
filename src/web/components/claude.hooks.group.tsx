import { useState } from "react";
import type { HookRow } from "../../server/claude.types.ts";
import { ClaudeList, type ClaudeListItem } from "@/components/claude.list.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { basenameArgs, humanize } from "@/lib/claude.text.ts";
import { matchesQuery } from "@/lib/claude.params.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

export const MANAGED_TITLE = "Managed by claude-manager";
export const NO_MATCHES = "No matches. Clear the search.";

/** When each hook event fires, in plain words (sentence case is added where it starts a line). */
const EVENT_TEXT: Record<string, string> = {
  PreToolUse: "before each tool", PostToolUse: "after each tool", PostToolUseFailure: "after a tool fails",
  UserPromptSubmit: "when you send a message", SessionStart: "when a session starts", SessionEnd: "when a session ends",
  Stop: "when Claude finishes a reply", SubagentStart: "when a helper agent starts", SubagentStop: "when a helper agent finishes",
  Notification: "when Claude sends a notice", PreCompact: "before a long chat is shortened", PermissionRequest: "when Claude asks for permission",
};
/** claude-manager's own hook subcommands, by what they do for the owner. */
const OURS_TEXT: [string, string][] = [["hook pre-tool-use", "claude-manager safety check"], ["hook sleep", "claude-manager sleep mode check"]];
/** Launchers skipped when naming the program a hook runs. */
const LAUNCHERS = new Set(["bun", "bunx", "node", "npx", "deno", "sh", "bash", "zsh", "python", "python3", "env", "exec"]);

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** When the hook fires, plus the tools it is limited to (no matcher or `*` means every tool). */
export function eventText(h: Pick<HookRow, "event" | "matcher">): string {
  const when = EVENT_TEXT[h.event] ?? `on ${humanize(h.event).toLowerCase()}`;
  return !h.matcher || h.matcher === "*" ? when : `${when} (only ${h.matcher})`;
}

/** The program a command runs: its first word after env assignments and launchers, without its folder. */
export function programOf(command: string): string {
  const words = basenameArgs(command).split(/\s+/).map((w) => w.replace(/^["']|["']$/g, "")).filter(Boolean);
  return words.find((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) && !LAUNCHERS.has(w)) ?? words[0] ?? "";
}

/** What the hook does, in plain words: claude-manager's own checks by name, else the program it runs. */
export function hookPurpose(h: Pick<HookRow, "ours" | "type" | "summary" | "detail">): string {
  if (h.ours) return OURS_TEXT.find(([tail]) => h.detail.includes(tail))?.[1] ?? "claude-manager";
  if (h.type !== "command") return `${humanize(h.type)} hook`;
  const p = programOf(h.summary);
  return p ? `Runs ${p}` : "Runs a command";
}

/** One plain sentence: what the hook does and when, e.g. "claude-manager safety check before each tool". */
export const hookSummary = (h: HookRow): string => `${hookPurpose(h)} ${eventText(h)}`;

/** Hooks whose event (raw or plain), matcher, command, purpose or source contain every word of `q`. */
export const filterHooks = (hooks: HookRow[], q: string): HookRow[] =>
  hooks.filter((h) => matchesQuery(q, h.event, eventText(h), hookPurpose(h), h.matcher, h.summary, h.scope, h.plugin));

/** Rows grouped by what they do (the same script on many events is one group), in first-seen order. */
export const groupByPurpose = (hooks: HookRow[]): [string, HookRow[]][] => [...Map.groupBy(hooks, hookPurpose)];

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
 * One hook as a list row: when it fires in plain words (inside a purpose group) or the whole sentence (`full`), the
 * command behind "Show command", and a Remove button only for removable rows when writing is allowed.
 */
export function hookItem(h: HookRow, o: { readOnly: boolean; busy: boolean; onAskRemove: (h: HookRow) => void; full?: boolean }): ClaudeListItem {
  const name = cap(o.full ? hookSummary(h) : eventText(h));
  const canRemove = !o.readOnly && h.removable;
  return {
    id: `${h.scope}:${h.plugin ?? ""}:${h.event}:${h.group}:${h.index}`,
    name,
    meta: h.detail ? <HookDetail detail={h.detail} /> : null,
    status: (h.scope !== "user" || h.plugin) && !h.ours ? (
      <>
        <SourceBadge scope={h.scope} />
        {h.plugin && <span className="text-xs break-all text-muted-foreground">{h.plugin}</span>}
      </>
    ) : undefined,
    actions: canRemove
      ? <Button size="xs" variant="outline" aria-label={`Remove hook: ${hookSummary(h)}`} disabled={o.busy} onClick={() => o.onAskRemove(h)} className={TAP}>Remove</Button>
      : undefined,
  };
}

/** One purpose heading with the moments it runs at. */
export function HookGroup({ purpose, hooks, ...o }: { purpose: string; hooks: HookRow[]; readOnly: boolean; busy: boolean; onAskRemove: (h: HookRow) => void }) {
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="text-sm font-medium break-words">{purpose} <span className="font-normal text-muted-foreground">({hooks.length})</span></h3>
      <ClaudeList heading="h4" label={`${purpose} hooks`} items={hooks.map((h) => hookItem(h, o))} />
    </section>
  );
}

/** claude-manager's own hooks: collapsed, read-only, with the way to change them. */
export function ManagedHooks({ hooks }: { hooks: HookRow[] }) {
  const items = hooks.map((h) => hookItem(h, { readOnly: true, busy: false, onAskRemove: () => {}, full: true }));
  return (
    <details className="min-w-0 rounded-md border p-3">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium md:min-h-0">{MANAGED_TITLE} ({hooks.length})</summary>
      <div className="mt-2 flex flex-col gap-2">
        <a href={settingsHref("protection")} className="w-fit rounded-sm text-sm underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:py-3">Change in Protection settings</a>
        <ClaudeList heading="h4" label={MANAGED_TITLE} items={items} />
      </div>
    </details>
  );
}

/** Hooks grouped by what they do, then claude-manager's own group. Hook-free apart from the row toggles. */
export function HooksList({ hooks, readOnly, busy = false, onAskRemove }: { hooks: HookRow[]; readOnly: boolean; busy?: boolean; onAskRemove: (h: HookRow) => void }) {
  const mine = hooks.filter((h) => !h.ours);
  const ours = hooks.filter((h) => h.ours);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {groupByPurpose(mine).map(([purpose, rows]) => <HookGroup key={purpose} purpose={purpose} hooks={rows} readOnly={readOnly} busy={busy} onAskRemove={onAskRemove} />)}
      {ours.length > 0 && <ManagedHooks hooks={ours} />}
    </div>
  );
}
