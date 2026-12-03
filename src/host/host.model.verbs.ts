import { CliError } from "../cli.error.ts";
import type { PermissionMode } from "../policy/policy.types.ts";
import { type Config, isTier, loadConfigSync } from "../config/config.store.ts";
import { allRoles, ownValue } from "../roles/roles.registry.ts";
import { chatArgv } from "./chat.argv.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import { DEFAULT_AGENT } from "./manager.spawn.ts";

// The `model` verb (v0.7.0): the owner switches a manager's model. See `ManagerRegistry.setModel` for live vs persist-only.

export type ModelRegistry = Pick<ManagerRegistry, "status" | "setModel">;

/**
 * The model a manager runs on without an owner pick, as a full id: its role's tier or pinned model (`allRoles`, which
 * applies `roleModels`), else a `roleModels` entry for an agent that is no role, else the manager preset (think tier).
 * The one resolver for a cleared pick and the plan guard's default.
 */
export function roleDefaultModel(config: Config, rec: Pick<ManagerRecord, "agent">): string {
  const roles = allRoles(config);
  const own = roles.find((r) => r.name === rec.agent);
  const pick = own ? undefined : ownValue(config.roleModels, rec.agent);
  if (pick) return isTier(pick) ? config.tiers[pick] : pick;
  const role = own ?? roles.find((r) => r.name === DEFAULT_AGENT);
  return role ? (role.model ?? config.tiers[role.tier]) : config.tiers.think;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

function str(args: unknown, key: string): string {
  const v = isRecord(args) ? args[key] : undefined;
  if (typeof v !== "string" || !v) throw new CliError(`${key} must be a non-empty string`);
  return v;
}

/**
 * `model { managerId, model: string | null, by }`; `roleModel` names the model a `null` goes back to for one manager.
 * A live child that refuses or never acks the switch is a 409 with the manager, the model and the cause.
 */
export function modelHandlers(reg: ModelRegistry, roleModel: (rec: ManagerRecord) => string = (rec) => roleDefaultModel(loadConfigSync(), rec)): HostHandlers {
  return {
    model: async (args) => {
      const id = str(args, "managerId");
      const by = str(args, "by");
      const model = isRecord(args) ? args.model : undefined;
      if (model !== null && typeof model !== "string") throw new CliError("model must be a non-empty string or null");
      if (model === "") throw new CliError("model must be a non-empty string or null");
      const rec = reg.status(id).manager; // 404 unknown
      if (model !== null) chatArgv({ id, mode: "resume", model }); // 400 on a bad alias or id (the spawn validator)
      const fallback = roleModel(rec);
      try {
        return await reg.setModel(id, model, fallback, by);
      } catch (err) {
        if (err instanceof CliError) throw err;
        throw new CliError(`switching manager ${id} to ${model ?? fallback} failed: ${msg(err)}`, 1, "conflict");
      }
    },
  };
}

/** Modes the owner may switch to. `bypassPermissions` is left out: the GUI never lifts the approval gate. */
export const SETTABLE_MODES: readonly PermissionMode[] = ["default", "acceptEdits", "plan", "auto", "dontAsk"];

/**
 * What the `permissionMode` verb needs from the registry: switch the live child now (`set_permission_mode`, 5 s ack) or,
 * when there is none or it did not ack, keep the mode for the next start; `applied` says which.
 */
export interface PermissionModeRegistry extends Pick<ManagerRegistry, "status"> {
  setPermissionMode(id: string, mode: PermissionMode, by: string): Promise<{ manager: ManagerRecord; applied: "live" | "next-start"; reason?: string }>;
}

/**
 * Body of the `permissionMode { managerId, mode, by }` verb: 400 on a mode outside `SETTABLE_MODES`, 404 unknown manager.
 * Not yet in `HOST_VERBS` (host.types.ts): the dispatcher registers it as `permissionMode: (args) => permissionModeVerb(reg, args)`.
 */
export async function permissionModeVerb(reg: PermissionModeRegistry, args: unknown) {
  const id = str(args, "managerId");
  const by = str(args, "by");
  const mode = str(args, "mode");
  if (!(SETTABLE_MODES as readonly string[]).includes(mode)) throw new CliError(`mode must be one of ${SETTABLE_MODES.join(", ")}`, 1, "invalid");
  reg.status(id); // 404 unknown
  try {
    return await reg.setPermissionMode(id, mode as PermissionMode, by);
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(`switching manager ${id} to permission mode ${mode} failed: ${msg(err)}`, 1, "conflict");
  }
}
