import { CliError } from "../cli.error.ts";
import type { PermissionMode } from "../policy/policy.types.ts";
import { ROLE_EFFORTS } from "../config/config.roles.ts";
import { type Config, isTier, loadConfigSync } from "../config/config.store.ts";
import { allRoles, ownValue } from "../roles/roles.registry.ts";
import { chatArgv } from "./chat.argv.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { ModeSet } from "./manager.lend.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import type { ModeAnchor } from "./task.mode.ts";
import { DEFAULT_AGENT, SETTABLE_MODES } from "./manager.spawn.ts";

export { SETTABLE_MODES };

// The `model` verb (v0.7.0): the owner switches a manager's model. See `ManagerRegistry.setModel` for live vs persist-only.

export type ModelRegistry = Pick<ManagerRegistry, "status" | "setModel" | "setEffort">;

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
 * `effort { managerId, effort: level | null, by }` does not fail on a child's refusal: the level is kept for its next start.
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
    effort: async (args) => {
      const id = str(args, "managerId");
      const by = str(args, "by");
      const effort = isRecord(args) ? args.effort : undefined;
      if (effort !== null && (typeof effort !== "string" || !ROLE_EFFORTS.includes(effort))) throw new CliError(`effort must be one of ${ROLE_EFFORTS.join(", ")}, or null`);
      try {
        return await reg.setEffort(id, effort, by);
      } catch (err) {
        if (err instanceof CliError) throw err;
        throw new CliError(`setting the effort of manager ${id} to ${effort ?? "auto"} failed: ${msg(err)}`, 1, "conflict");
      }
    },
  };
}


/**
 * What the `permissionMode` verb needs from the registry: switch the live child now (`set_permission_mode`, 5 s ack) or,
 * when there is none or it did not ack, keep the mode for the next start; `applied` says which.
 */
export interface PermissionModeRegistry extends Pick<ManagerRegistry, "status"> {
  setPermissionMode(id: string, mode: PermissionMode, by: string, confirm?: boolean): Promise<ModeSet>;
  lendMode?: ManagerRegistry["lendMode"];
}

/**
 * `permissionMode { managerId, mode, by, confirm?, task? }`: 400 on a mode outside `SETTABLE_MODES`, 404 unknown manager, 409 bypass without `confirm`.
 * `task`: bypass for the current request only (manager.lend.ts); `anchor` says which one that is, without it nothing is lent.
 */
export function permissionModeHandlers(reg: PermissionModeRegistry, anchor?: (id: string) => ModeAnchor): HostHandlers {
  return {
    permissionMode: async (args) => {
      const id = str(args, "managerId");
      const by = str(args, "by");
      const mode = str(args, "mode");
      if (!(SETTABLE_MODES as readonly string[]).includes(mode)) throw new CliError(`mode must be one of ${SETTABLE_MODES.join(", ")}`, 1, "invalid");
      const { confirm, task } = args as { confirm?: unknown; task?: unknown };
      if (task !== undefined && (task !== true || mode !== "bypassPermissions")) throw new CliError("task: only true, with bypassPermissions", 1, "invalid");
      reg.status(id); // 404 unknown
      try {
        if (task) {
          if (!reg.lendMode || !anchor) throw new CliError("Not changed: the task list is not available, so the end of the task could not be seen", 1, "conflict");
          return await reg.lendMode(id, by, confirm === true, () => anchor(id));
        }
        return await reg.setPermissionMode(id, mode as PermissionMode, by, confirm === true);
      } catch (err) {
        if (err instanceof CliError) throw err;
        throw new CliError(`switching manager ${id} to permission mode ${mode} failed: ${msg(err)}`, 1, "conflict");
      }
    },
  };
}
