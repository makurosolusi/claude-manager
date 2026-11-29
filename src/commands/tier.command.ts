import { applyConfig } from "../config/config.apply.ts";
import { loadConfig, TIER_ALIAS, TIER_ENV, TIERS, type Tier } from "../config/config.store.ts";
import { TIER_NEW_SESSIONS_NOTE } from "../roles/model.ids.ts";
import { setTierModel } from "../roles/roles.service.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager tier [set <think|work|basic> <model-id>]

Tiers map to Claude Code aliases: think -> opus, work -> sonnet, basic -> haiku.
"tier set" changes the model ID behind an alias and re-applies every install,
so role files stay unchanged when model names change.

Examples:
  claude-manager tier
  claude-manager tier set think claude-opus-5-5`;

export const tierCommand: Command = {
  name: "tier",
  summary: "Show or change the model behind each tier",
  usage: USAGE,
  async run(args) {
    const config = await loadConfig();
    const [sub, tier, model] = args;
    if (!sub) {
      for (const t of TIERS) {
        console.log(`${t.padEnd(6)} ${TIER_ALIAS[t].padEnd(7)} ${config.tiers[t].padEnd(24)} (${TIER_ENV[t]})`);
      }
      return 0;
    }
    if (sub !== "set") throw usageError("tier", `unknown subcommand "${sub}"`, USAGE);
    if (!tier || !model) throw usageError("tier set", "expected <think|work|basic> <model-id>", USAGE);
    const { applied } = await applyConfig((c) => setTierModel(c, tier, model), { skipUnchanged: true });
    console.log(`${tier} (${TIER_ALIAS[tier as Tier]}) -> ${model}; re-applied ${applied} install(s)`);
    console.log(TIER_NEW_SESSIONS_NOTE);
    return 0;
  },
};
