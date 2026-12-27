import { useState } from "react";
import { Webhook } from "lucide-react";
import type { HookRow } from "../../server/claude.types.ts";
import { ClaudeList, type ClaudeListItem } from "@/components/claude.list.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { UI_ICON } from "@/lib/icon.map.ts";
import { basenameArgs, humanize } from "@/lib/claude.text.ts";
import { matchesQuery } from "@/lib/claude.params.ts";
import { HOOK_SAY } from "@/lib/claude.extras.words.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

export const MANAGED_TITLE = HOOK_SAY("en").managedTitle;
export const OWN_HOOKS = HOOK_SAY("en").ownHooks;
export const NO_MATCHES = HOOK_SAY("en").noMatches;

/** Most matcher words a title names before "and others". */
const MATCH_MAX = 3;
/** claude-manager's own hook subcommands, by what they do for the owner. */
const OURS_TEXT = [["hook pre-tool-use", "safetyCheck"], ["hook sleep", "sleepCheck"]] as const;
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
  const t = HOOK_SAY();
  const words = [...new Set((matcher.match(/mcp__\w+|[A-Za-z]\w*/g) ?? []).map((w) => (w.startsWith("mcp__") ? "MCP" : t.matchers[w] ?? w)))];
  if (!words.length) return t.someTools;
  return words.length > MATCH_MAX ? t.andOthers(words.slice(0, MATCH_MAX).join(", ")) : words.join(", ");
}

/** When the hook fires, plus the tools it is limited to in plain words (never the raw pattern). */
export function eventText(h: Pick<HookRow, "event" | "matcher">): string {
  const t = HOOK_SAY();
  const when = t.events[h.event] ?? t.happens(humanize(h.event).toLowerCase());
  const only = matcherText(h.matcher);
  return only ? t.only(when, only) : when;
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
  const t = HOOK_SAY();
  if (h.ours) return t.managedTitle;
  if (h.plugin) return t.fromPlugin(h.plugin.split("@")[0]!);
  const app = h.type === "command" ? appOf(h.detail || h.summary) : null;
  return app ? t.fromApp(app) : t.ownHooks;
}

/** What one hook does, in plain words: claude-manager's own checks by name, else whose script it runs. */
export function hookPurpose(h: Pick<HookRow, "ours" | "type" | "summary" | "detail" | "plugin">): string {
  const t = HOOK_SAY();
  if (h.ours) return t[OURS_TEXT.find(([tail]) => h.detail.includes(tail))?.[1] ?? "check"];
  if (h.type !== "command") return t.typeHook(humanize(h.type));
  const owner = hookOwner(h);
  return owner === t.ownHooks ? t.yourScript : t.scriptOf(`${owner.charAt(0).toLowerCase()}${owner.slice(1)}`);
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
  const t = HOOK_SAY();
  return moments.length === 1 ? t.runs(moments[0]!) : t.runsMany(moments.length, moments.slice(0, 2).join(t.and));
}

/** "Show command" toggle under a row name; opens the full masked command in a code block. */
function HookDetail({ detail }: { detail: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-11 text-xs text-foreground underline-offset-2 hover:underline md:min-h-0">
        {open ? HOOK_SAY().hideCommand : HOOK_SAY().showCommand}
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
      ? <Button size="xs" variant="outline" aria-label={HOOK_SAY().removeAria(hookSummary(h))} disabled={o.busy} onClick={() => o.onAskRemove(h)} className={TAP}>{HOOK_SAY().remove}</Button>
      : undefined,
  };
}

/** A group named after a program ("From jcode") gets one line saying what that means; plugin and own groups need none. */
export function ownerNote(owner: string): string | null {
  const t = HOOK_SAY();
  const prefix = t.fromApp("");
  if (!owner.startsWith(prefix) || owner.startsWith(t.pluginPrefix)) return null;
  return t.addedBy(owner.slice(prefix.length));
}

/** One owner heading, its one-line summary, and the moments it runs at. */
export function HookGroup({ owner, hooks, ...o }: { owner: string; hooks: HookRow[]; readOnly: boolean; busy: boolean; onAskRemove: (h: HookRow) => void }) {
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="flex items-center gap-1.5 text-sm font-medium break-words">
        <Webhook aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0">{owner} <span className="font-normal text-muted-foreground">({hooks.length})</span></span>
      </h3>
      {ownerNote(owner) && <p className="text-xs text-muted-foreground">{ownerNote(owner)}</p>}
      <p className="text-xs text-muted-foreground">{groupNote(hooks)}</p>
      <ClaudeList heading="h4" label={HOOK_SAY().groupLabel(owner)} items={hooks.map((h) => hookItem(h, o))} />
    </section>
  );
}

/** claude-manager's own hooks: collapsed, read-only, one row per distinct check and moment, with the way to change them. */
export function ManagedHooks({ hooks }: { hooks: HookRow[] }) {
  const rows = [...Map.groupBy(hooks, hookSummary).values()].map((same) => {
    const item = hookItem(same[0]!, { readOnly: true, busy: false, onAskRemove: () => {}, full: true });
    return same.length > 1 ? { ...item, name: `${item.name} (${same.length})` } : item;
  });
  const t = HOOK_SAY();
  return (
    <details className="group min-w-0 rounded-md bg-foreground/[0.04] p-3">
      <summary className="flex min-h-11 cursor-pointer items-center gap-1.5 text-sm font-medium md:min-h-0">
        <UI_ICON.collapsed aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />{t.managedTitle} ({hooks.length})
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">{t.managedNote}</p>
        <a href={settingsHref("protection")} className="w-fit rounded-sm text-sm underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:py-3">{t.changeInProtection}</a>
        <ClaudeList heading="h4" label={t.managedTitle} items={rows} />
      </div>
    </details>
  );
}

/** "17 hooks": the one count the Hooks tab and the Settings tab both show. */
export const hookCount = (n: number): string => HOOK_SAY().count(n);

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
