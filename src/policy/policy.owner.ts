import type { Config } from "../config/config.store.ts";
import type { Caller } from "../control/control.caller.ts";
import { conflict } from "./policy.service.ts";
import type { PolicyConfig } from "./policy.types.ts";
import { modeOf } from "./preset.builtin.ts";
import { userDefaultMode } from "./preset.settings.ts";

// The one check on giving agents more rights, run by `applyPolicy` for every route (CLI, API, MCP, presets, undo).
// Limit: the dashboard's HTTP API has no caller, so a same-user process that fetches the page's token and calls it directly
// passes as the owner, as one that fakes a terminal or edits config.json does. Nothing here can tell them apart; with
// protection on, the hook asks about such calls (`changesProtection`).

const SKIP = "bypassPermissions";
const allows = (o: PolicyConfig["overrides"] | undefined): string[] =>
  Object.entries(o ?? {}).flatMap(([row, cells]) => Object.entries(cells).flatMap(([cap, d]) => (d === "allow" ? [`${row}.${cap} = allow`] : [])));

/** What `next` allows that `before` did not, in effect or stored in a preset: allow cells and skip permissions. */
async function loosened(before: PolicyConfig | undefined, next: PolicyConfig | undefined): Promise<string[]> {
  const now = allows(before?.overrides);
  const fresh = new Set(allows(next?.overrides).filter((c) => !now.includes(c)));
  let skips = next?.presets?.active?.mode === SKIP;
  for (const c of next?.presets?.custom ?? []) {
    const old = before?.presets?.custom.find((o) => o.id === c.id);
    const had = [...now, ...allows(old?.overrides)];
    for (const cell of allows(c.overrides)) if (!had.includes(cell)) fresh.add(cell);
    if (c.mode === SKIP && old?.mode !== SKIP) skips = true;
  }
  if (skips && modeOf(await userDefaultMode()) !== SKIP) fresh.add("skip permissions");
  return [...fresh];
}

/** 409 unless the owner made this change: no caller = a dashboard click; a command line must have asked in a terminal. */
export async function assertOwnerLoosens(before: Config, next: Config, caller: Caller | undefined): Promise<void> {
  if (!caller) return;
  const what = (await loosened(before.policy, next.policy)).join(", ");
  if (!what || (!caller.agent && caller.confirmed === what)) return;
  if (caller.agent) conflict(`Only the owner allows this: ${what}. Ask them to set it on the Protection page.`);
  caller.needs = what;
  conflict(`Not changed. This needs your yes in a terminal: ${what}. Run it in one, or set it on the Protection page.`);
}
