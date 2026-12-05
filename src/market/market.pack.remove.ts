import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { DEFAULT_DIVISION_ID } from "../config/config.divisions.ts";
import { findDivision, removeDivision } from "../divisions/divisions.service.ts";
import { removeRole } from "../roles/roles.service.ts";
import { isEdited } from "./market.installed.ts";

export interface PackRemoveDone {
  /** Agents fired because the pack hired them and nothing else uses them. */
  fired: string[];
  kept: { name: string; why: string }[];
}

/**
 * Config transform that deletes a division. With `fireHired` it also fires the agents its pack hired, except those still on
 * another division's roster (Default's too) and those edited since the hire (both listed in `done.kept`).
 */
export function packRemoveBuild(divisionId: string, fireHired: boolean): { build: ConfigBuild; done: PackRemoveDone } {
  const done: PackRemoveDone = { fired: [], kept: [] };
  const build: ConfigBuild = async (config, manifest) => {
    const division = findDivision(config, divisionId);
    if (fireHired && !division.pack) throw new CliError(`division "${divisionId}" did not come from a market pack; there is nothing to fire`, 1, "conflict");
    let next = removeDivision(config, divisionId);
    done.fired = [];
    done.kept = [];
    for (const name of fireHired ? division.pack!.hired : []) {
      const role = next.customRoles[name];
      if (!role) continue; // already gone
      // A hand-made agent that took a fired name later must survive: only an agent of the pack's own market is ours to fire.
      if (role.origin?.source !== "market" || !role.origin.ref.startsWith(`${division.pack!.ref.split("/")[0]}/`)) {
        done.kept.push({ name, why: "no longer a hire from this market" });
        continue;
      }
      const user = next.divisions?.list.find((d) => d.roster.includes(name))?.id ?? (next.divisions?.defaultRoster?.includes(name) ? DEFAULT_DIVISION_ID : undefined);
      if (user) done.kept.push({ name, why: `still on the "${user}" division` });
      else if (await isEdited(next, name)) done.kept.push({ name, why: "edited after it was hired" });
      else {
        next = removeRole(next, name, manifest);
        done.fired.push(name);
      }
    }
    return next;
  };
  return { build, done };
}
