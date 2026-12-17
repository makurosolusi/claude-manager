import { realPath } from "../storage/path.real.ts";
import type { HookGroup } from "../install/settings.hooks.ts";
import { isUnattended } from "../nodes/nodes.role.ts";
import { sleepHooks } from "../policy/policy.hook.ts";
import { asleepAt } from "../policy/policy.sleep.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import { lastSleepEvent, type SleepEvent } from "../policy/sleep.events.ts";
import type { HostEvent } from "./host.event.types.ts";
import type { HostHandlers } from "./host.socket.ts";

// Sleep scope "managers" (v2.0.0): nothing machine-wide is written, so the host hands each manager child it spawns
// `denyInsteadOfPrompting` and the sleep hook groups through `--settings`. A manager already running when sleep starts
// keeps its old settings (permission mode included) until its next spawn; meanwhile the PreToolUse hook (reads the snapshot
// on every call) and the host's approval relay (`awayDecision`, with protection on or off) deny its prompts at once, so it
// never waits on the owner.

/** The realpath (the sleep project is stored realpath'd), or `dir` itself when it can't be resolved (`log` says so). */
export function realOr(dir: string, log: (line: string) => void = () => undefined): string {
  try {
    return realPath(dir);
  } catch (err) {
    log(`sleep: cannot resolve ${dir}, matching it as given: ${(err as Error).message}`); // a missing cwd fails the spawn itself
    return dir;
  }
}

/** The per-spawn `--settings` part sleep adds: the sleep hooks and, with protection on, the deny key. */
export interface SleepSpawnSettings {
  permissions?: { denyInsteadOfPrompting: true };
  hooks: Record<string, HookGroup[]>;
}

/**
 * What a manager child spawned now in `cwd` gets from sleep: null unless a scope-"managers" sleep covers `cwd`. On an
 * unattended node (no person at the keyboard) it always gets the deny key and the AskUserQuestion guard, asleep or not.
 * The hook groups need a hook command; when none can be built (a source-run host without the dev opt-in) the child
 * still gets the deny key and `log` says why the hooks are missing.
 */
export function sleepSpawnSettings(
  snap: PolicySnapshot | null, cwd: string, now: Date, log: (line: string) => void, execPath = process.execPath,
  unattended = isUnattended(),
): SleepSpawnSettings | null {
  const asleep = !!snap?.sleep && snap.sleep.scope === "managers" && asleepAt(snap, now, [realOr(cwd)]);
  if (!asleep && !unattended) return null;
  const guard = !asleep || snap!.protect !== "off";
  const hooks: Record<string, HookGroup[]> = {};
  try {
    for (const h of sleepHooks(execPath, undefined, guard)) if (asleep || h.event === "PreToolUse") (hooks[h.event] ??= []).push(h.group);
  } catch (err) {
    log(`sleep: starting the manager without the sleep hooks (no continuations or sleep notes): ${(err as Error).message}`);
  }
  return { ...(guard ? { permissions: { denyInsteadOfPrompting: true as const } } : {}), hooks };
}

/**
 * The `sleep.changed` verb: the CLI, API or MCP tool logged a change and pokes the host, which re-reads the last log line
 * and sends one `sleep` event, once per line id. The poke carries nothing, so a forged one cannot fake a notice.
 * A change made before this host started is not announced again.
 */
export function sleepVerbs(d: { emit: (e: HostEvent) => void; last?: () => SleepEvent | null; log?: (line: string) => void }): Pick<HostHandlers, "sleep.changed"> {
  const log = d.log ?? (() => undefined);
  // An unreadable log must never stop the host: it is logged and read as empty.
  const last = () => {
    try {
      return (d.last ?? lastSleepEvent)();
    } catch (err) {
      log(`sleep: cannot read the sleep events log, no notice sent: ${(err as Error).message}`);
      return null;
    }
  };
  let sent = last()?.id ?? null;
  return {
    "sleep.changed": () => {
      const event = last();
      if (!event || event.id === sent) return { sent: false };
      sent = event.id;
      d.emit({ type: "sleep", event });
      return { sent: true };
    },
  };
}

/** `base` (a terminal child's hooks) with the sleep part merged in: hook groups appended per event, the deny key added. */
export function withSleepSettings<T extends { hooks: Record<string, HookGroup[]> }>(base: T, sleep: SleepSpawnSettings | null): T {
  if (!sleep) return base;
  const hooks = { ...base.hooks };
  for (const [event, groups] of Object.entries(sleep.hooks)) hooks[event] = [...(hooks[event] ?? []), ...groups];
  return { ...base, hooks, ...(sleep.permissions ? { permissions: sleep.permissions } : {}) };
}
