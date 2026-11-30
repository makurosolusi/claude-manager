import { loadConfig } from "../config/config.store.ts";
import { loadManifest, skippedPresets } from "../install/install.manifest.ts";
import { PROTECTION_LINE } from "../policy/policy.apply.ts";
import { effectivePolicy, matrixOf } from "../policy/policy.effective.ts";

/** `policy show`: the mode, and only the cells the owner set. */
export async function showPolicy(json: boolean): Promise<number> {
  const config = await loadConfig();
  const protect = config.policy?.enabled ? (config.policy.protect ?? "off") : "off";
  const cells = Object.entries(matrixOf(effectivePolicy(config, skippedPresets(await loadManifest())))).flatMap(([row, set]) =>
    Object.entries(set).map(([cap, decision]) => ({ row, cap, decision })));
  if (json) return console.log(JSON.stringify({ protect, cells, policy: config.policy ?? null }, null, 2)), 0;
  console.log(PROTECTION_LINE[protect]);
  console.log(cells.length ? "\nCells you set:" : "\nNo cells set: everything else is left to Claude Code's own permission mode.");
  for (const c of cells) console.log(`  ${c.row} ${c.cap} ${c.decision}`);
  return 0;
}
