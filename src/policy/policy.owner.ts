import { agentMayPublish, type Config } from "../config/config.store.ts";
import type { Caller } from "../control/control.caller.ts";
import { PRESET_ROLES, type Role } from "../roles/roles.presets.ts";
import { allRoles } from "../roles/roles.registry.ts";
import { effectivePolicy } from "./policy.effective.ts";
import { CAPABILITIES, GUARDED_CAPS, UNKNOWN_ROW } from "./policy.presets.ts";
import { conflict, migratePolicy } from "./policy.service.ts";
import { ONLY_ROLE } from "./policy.toolbox.ts";
import type { Capability, Decision, PolicyConfig } from "./policy.types.ts";
import { modeOf } from "./preset.builtin.ts";
import { userDefaultMode } from "./preset.settings.ts";
import { assertAgentSleep } from "./sleep.authority.ts";

// The one check on giving agents more rights, or on changing the two agents that judge shared tools, run by `applyPolicy`
// and `applyConfig` for every route (CLI, API, MCP, presets, undo, roles, hires).
// Limit: the dashboard's HTTP API has no caller, so a same-user process that fetches the page's token and calls it directly
// passes as the owner, as one that fakes a terminal or edits config.json does. Nothing here can tell them apart; with
// protection on, the hook asks about such calls (`changesProtection`).

const SKIP = "bypassPermissions";
type Cells = PolicyConfig["overrides"];
/** How much a cell stops. A `default` set on a cap protection asks about is weaker than no cell: it silences that ask. */
const strength = (d: Decision | undefined, cap: string): number =>
  d === "deny" ? 4 : d === "ask" ? 3 : d === undefined ? 2 : d === "default" ? (GUARDED_CAPS.includes(cap as Capability) ? 1 : 2) : 0;
const cellOf = (o: Cells | undefined, row: string, cap: Capability) => (o && Object.hasOwn(o, row) ? o[row]![cap] : undefined);

/** The cells weaker in `next` than in `was`; one that equals `same`'s is not new. */
function weaker(was: Cells, next: Cells, same: Cells = {}): string[] {
  return [...new Set([...Object.keys(was), ...Object.keys(next)])].flatMap((row) => CAPABILITIES.flatMap((cap) => {
    const d = cellOf(next, row, cap);
    const known = d !== undefined && d === cellOf(same, row, cap);
    return !known && strength(d, cap) < strength(cellOf(was, row, cap), cap) ? [`${row}.${cap} = ${d ?? "default"}`] : [];
  }));
}

/** What `next` stops less than `before`, in effect or stored in a preset: weaker cells, lost or gained rows, skip permissions. */
async function loosened(before: Config, next: Config): Promise<string[]> {
  const was = before.policy?.overrides ?? {};
  const fresh = new Set(weaker(was, next.policy?.overrides ?? {}));
  // A role without a row runs as `unknown`: losing one trades its cells for unknown's, gaining one the other way round.
  const rowsOf = (c: Config) => effectivePolicy(c).map((r) => r.row);
  const [had, has] = [rowsOf(before), rowsOf(next)];
  const runsAs = (rows: string[], o: Cells, row: string): Cells => ({ [row]: o[rows.includes(row) ? row : UNKNOWN_ROW] ?? {} });
  for (const row of [...had, ...has].filter((r) => had.includes(r) !== has.includes(r))) {
    for (const cell of weaker(runsAs(had, was, row), runsAs(has, next.policy?.overrides ?? {}, row))) fresh.add(cell);
  }
  const [old, custom] = [before.policy?.presets?.custom ?? [], next.policy?.presets?.custom ?? []];
  for (const o of old) for (const cell of weaker(o.overrides, custom.find((c) => c.id === o.id)?.overrides ?? {})) fresh.add(cell);
  const added = custom.filter((c) => !old.some((o) => o.id === c.id));
  for (const c of added) for (const cell of weaker({}, c.overrides, was)) fresh.add(cell);
  const activeSkips = (c: Config) => c.policy?.presets?.active?.mode === SKIP;
  const skips = (activeSkips(next) && !activeSkips(before)) || custom.some((c) => c.mode === SKIP && old.find((o) => o.id === c.id)?.mode !== SKIP);
  if (before.marketAgentPublish === false && next.marketAgentPublish !== false) fresh.add("marketAgentPublish = on"); // the manager may then publish with the owner's token
  const kept = new Set(next.privateProjects ?? []);
  for (const path of before.privateProjects ?? []) if (!kept.has(path)) fresh.add(`project made public: ${path}`); // an agent may mark a project private; only the owner undoes it
  if (skips && modeOf(await userDefaultMode()) !== SKIP) fresh.add("skip permissions");
  return [...fresh];
}

/** What of a role is not its definition: which model runs it and how it looks in the app. */
const NOT_DEFINITION = ["tier", "model", "effort", "icon", "source", "disabled"];

/**
 * The parts of the reviewer's and toolsmith's definitions that `next` changes to anything but the built-in. The install
 * records whatever it renders as ours (policy.toolbox.roles.ts), so this is where a change to who judges tools is caught.
 */
function judgesChanged(before: Config, next: Config): string[] {
  const partsOf = (roles: Role[], name: string) => ({ ...roles.find((r) => r.name === name) }) as Record<string, unknown>;
  const [had, has] = [allRoles(before), allRoles(next)];
  return Object.values(ONLY_ROLE).sort().flatMap((name) => {
    const [was, now, builtIn] = [partsOf(had, name), partsOf(has, name), partsOf(PRESET_ROLES, name)];
    return [...new Set([...Object.keys(was), ...Object.keys(now)])]
      .filter((k) => !NOT_DEFINITION.includes(k) && !Bun.deepEquals(now[k], was[k]) && !Bun.deepEquals(now[k], builtIn[k]))
      .map((k) => `${name} ${k}`);
  });
}

/** 409 for an agent: `what` is the owner's alone. */
export function ownerOnly(caller: Caller | undefined, what: string): void {
  if (caller?.agent) conflict(`Only the owner can do this: ${what}. Ask them.`);
}

export const AGENT_PUBLISH_HINT = "Turn on 'Let the manager publish' in Settings › Market, or run: claude-manager config set marketAgentPublish true";

/** An agent may publish only when the owner has not turned `marketAgentPublish` off, never with `--bump major`, and only to a market that holds the owner's token. */
export function assertAgentMayPublish(config: Config, caller: Caller | undefined, o: { major: boolean; hasToken: boolean }): void {
  if (!caller?.agent) return;
  if (!agentMayPublish(config)) conflict(`Only the owner can do this: publish to a market. ${AGENT_PUBLISH_HINT}`);
  if (o.major) ownerOnly(caller, "publish with --bump major");
  if (!o.hasToken) ownerOnly(caller, "publish to a market that holds no saved token of yours");
}

/** An agent may not uninstall what holds the owner's choices: cells (in effect or in a preset) or a protection mode. */
export function assertOwnerUninstalls(config: Config, caller: Caller): void {
  const p = migratePolicy(config, new Date()).config.policy;
  const cells = [p?.overrides ?? {}, ...(p?.presets?.custom ?? []).map((c) => c.overrides)].some((o) => Object.keys(o).length);
  if (cells || (p?.enabled && p.protect !== "off")) ownerOnly(caller, "uninstall while cells are set or protection is on");
}

/** True when a write turns sleep on, off or changes its end (an expiry the clock ended is not a change). */
function sleepChanged(before: Config, next: Config): boolean {
  const [a, b] = [before.policy?.sleep, next.policy?.sleep];
  if (a && !b) return next.policy?.lastSleep?.how !== "auto";
  return JSON.stringify(a) !== JSON.stringify(b);
}

/** 409 unless the owner made this change: no caller = a dashboard click; a command line must have asked in a terminal. An agent changes sleep only within `assertAgentSleep`'s limits. */
export async function assertOwnerLoosens(before: Config, next: Config, caller: Caller | undefined, now = new Date()): Promise<void> {
  if (!caller) return;
  if (caller.agent && sleepChanged(before, next)) assertAgentSleep(before, next, caller, now);
  const [rights, judges] = [await loosened(before, next), judgesChanged(before, next)];
  const what = [...rights, ...judges].join(", ");
  if (!what || (!caller.agent && caller.confirmed === what)) return;
  const page = [...(rights.length ? ["the Protection page"] : []), ...(judges.length ? ["the Team page"] : [])].join(" and ");
  if (caller.agent) conflict(`Only the owner allows this: ${what}. Ask them to set it on ${page}.`);
  caller.needs = what;
  conflict(`Not changed. This needs your yes in a terminal: ${what}. Run it in one, or set it on ${page}.`);
}
