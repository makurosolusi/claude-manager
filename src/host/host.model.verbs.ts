import { CliError } from "../cli.error.ts";
import { TIER_ALIAS } from "../config/config.store.ts";
import { chatArgv } from "./chat.argv.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";

// The `model` verb (v0.7.0): the owner switches a manager's model. See `ManagerRegistry.setModel` for live vs persist-only.

export type ModelRegistry = Pick<ManagerRegistry, "status" | "setModel">;

/** The model a cleared pick falls back to: the manager role runs on the `think` tier. */
const defaultRoleModel = (_rec: ManagerRecord): string => TIER_ALIAS.think;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function str(args: unknown, key: string): string {
  const v = isRecord(args) ? args[key] : undefined;
  if (typeof v !== "string" || !v) throw new CliError(`${key} must be a non-empty string`);
  return v;
}

/** `model { managerId, model: string | null, by }`; `roleModel` names the model a `null` goes back to for one manager. */
export function modelHandlers(reg: ModelRegistry, roleModel: (rec: ManagerRecord) => string = defaultRoleModel): HostHandlers {
  return {
    model: async (args) => {
      const id = str(args, "managerId");
      const by = str(args, "by");
      const model = isRecord(args) ? args.model : undefined;
      if (model !== null && typeof model !== "string") throw new CliError("model must be a non-empty string or null");
      if (model === "") throw new CliError("model must be a non-empty string or null");
      const rec = reg.status(id).manager; // 404 unknown
      if (model !== null) chatArgv({ id, mode: "resume", model }); // 400 on a bad alias or id (the spawn validator)
      return reg.setModel(id, model, roleModel(rec), by);
    },
  };
}
