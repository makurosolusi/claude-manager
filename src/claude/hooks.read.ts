import { basename } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Manifest } from "../install/install.manifest.ts";
import { liveBinPath } from "../install/live.binary.ts";
import type { HookEvent } from "../install/settings.hooks.ts";
import type { HookRow } from "../server/claude.types.ts";
import { tildify } from "./path.display.ts";
import { maskText } from "./secret.mask.ts";
import { CM_OWNED_MESSAGE } from "./settings.keys.ts";
import type { LoadedSource } from "./settings.read.ts";
import { sameFile } from "./text.file.ts";

// Hooks from the settings files (PLAN/17 §2, §6): list them with an `ours` flag, and remove one entry with pruning.
// ponytail: plugin `hooks/hooks.json` and skill/agent frontmatter hooks aren't listed; add them with the plugin scan.

const CM_BIN = "claude-manager";
const MAX_SUMMARY = 300;
/** Cap for `HookRow.detail`, the full masked command. */
export const MAX_DETAIL = 4096;
/** The subcommands claude-manager installs as hooks; a command line ending in one is ours. */
const CM_HOOK_TAILS = ["hook pre-tool-use", "hook sleep"];
/** A source checkout's entry point (`bun <path>/src/cli.ts hook …`). */
const DEV_CLI_RE = /(?:^|\/)src\/cli\.ts$/;
type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Hook groups claude-manager recorded for the settings file at `path` (compared by real path, so a symlink matches), by event. */
export function ownedGroups(manifest: Manifest, path: string): { event: HookEvent; group: unknown }[] {
  const out: { event: HookEvent; group: unknown }[] = [];
  for (const rec of Object.values(manifest.installs)) if (sameFile(rec.settingsPath, path)) out.push(...(rec.hooks ?? []));
  const pol = manifest.policy;
  if (pol && sameFile(pol.settingsPath, path)) {
    if (pol.hook) out.push({ event: "PreToolUse", group: pol.hook.group });
    out.push(...(pol.extraHooks ?? []));
  }
  return out;
}

/**
 * True when the hook runs claude-manager: the live copy or any `claude-manager` on the command line, a command line that
 * ends in `hook pre-tool-use` / `hook sleep`, or a dev-mode `<path>/src/cli.ts hook …`.
 */
export function runsClaudeManager(hook: unknown): boolean {
  if (!isObj(hook)) return false;
  const args = Array.isArray(hook.args) ? hook.args.filter((a): a is string => typeof a === "string") : [];
  const tokens = [...str(hook.command).split(/\s+/), ...args].map((t) => t.replace(/^["']|["']$/g, "")).filter(Boolean);
  const tail = tokens.slice(-2).join(" ");
  if (CM_HOOK_TAILS.includes(tail)) return true;
  return tokens.some((t, i) => t === liveBinPath() || basename(t) === CM_BIN || (DEV_CLI_RE.test(t) && tokens[i + 1] === "hook"));
}

/** Masked command, args, url, server/tool or prompt with the home directory shown as `~`; `cap` limits the raw text. */
function render(hook: Obj, cap: number): string {
  const args = Array.isArray(hook.args) ? hook.args.map(String) : [];
  const parts = hook.command !== undefined ? [str(hook.command), ...args]
    : hook.url !== undefined ? [str(hook.url)]
    : hook.tool !== undefined ? [[str(hook.server), str(hook.tool)].filter(Boolean).join("/")]
    : [str(hook.prompt)];
  return maskText(tildify(parts.join(" ")).slice(0, cap)).text;
}

/** Groups of `hooks.<event>` as an array; anything else in the file is skipped, never thrown. */
const groupsOf = (hooks: unknown, event: string): unknown[] => (isObj(hooks) && Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : []);

/** Every hook entry of the settings sources, in file order. Managed and legacy rows are never removable, nor are ours. */
export function listHooks(sources: LoadedSource[], manifest: Manifest): HookRow[] {
  const rows: HookRow[] = [];
  for (const s of sources) {
    const hooks = s.parsed?.hooks;
    if (!isObj(hooks)) continue;
    const owned = ownedGroups(manifest, s.file.path);
    for (const event of Object.keys(hooks)) {
      groupsOf(hooks, event).forEach((group, g) => {
        if (!isObj(group) || !Array.isArray(group.hooks)) return;
        const groupOurs = owned.some((o) => o.event === event && Bun.deepEquals(o.group, group));
        group.hooks.forEach((hook, i) => {
          if (!isObj(hook)) return;
          const ours = groupOurs || runsClaudeManager(hook);
          const matcher = typeof group.matcher === "string" ? maskText(group.matcher).text : null;
          const removable = !ours && s.file.scope !== "managed" && !s.file.legacy;
          rows.push({ event, matcher, type: str(hook.type) || "command", summary: render(hook, MAX_SUMMARY), detail: render(hook, MAX_DETAIL), scope: s.file.scope, group: g, index: i, ours, removable });
        });
      });
    }
  }
  return rows;
}

/**
 * Removes `hooks.<event>[group].hooks[index]` from a parsed settings object; then an empty group, event list or `hooks`
 * object is pruned. 404 when there's no such entry; 409 when claude-manager owns it (`owned` = ownedGroups of the file).
 */
export function removeHook(obj: Obj, event: string, group: number, index: number, owned: { event: string; group: unknown }[]): void {
  const hooks = obj.hooks;
  const groups = groupsOf(hooks, event);
  const target = groups[group];
  const entries = isObj(target) && Array.isArray(target.hooks) ? (target.hooks as unknown[]) : undefined;
  if (!entries || !isObj(entries[index])) throw new CliError(`no hook ${event}[${group}].hooks[${index}] in this file; reload`, 1, "not_found");
  if (owned.some((o) => o.event === event && Bun.deepEquals(o.group, target)) || runsClaudeManager(entries[index])) {
    throw new CliError(`this hook is ${CM_OWNED_MESSAGE}`, 1, "conflict");
  }
  entries.splice(index, 1);
  if (entries.length === 0) groups.splice(group, 1);
  if (groups.length === 0) delete (hooks as Obj)[event];
  if (Object.keys(hooks as Obj).length === 0) delete obj.hooks;
}
