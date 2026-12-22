import { applyConfig } from "../config/config.apply.ts";
import { type Config, loadConfig, TIER_ALIAS, TIER_ENV, TIERS, type Tier } from "../config/config.store.ts";
import { TIER_NEW_SESSIONS_NOTE } from "../roles/model.ids.ts";
import { setTierModel } from "../roles/roles.service.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager tier [set <think|work|basic> <model-id|latest>]

Tiers map to Claude Code aliases: think -> opus, work -> sonnet, basic -> haiku.
A tier you never set follows the newest model of its family, marked "(newest)".
"tier set" pins a model ID behind an alias and re-applies every install,
so role files stay unchanged when model names change; "latest" unpins it.

Examples:
  claude-manager tier
  claude-manager tier set think claude-opus-5-5
  claude-manager tier set think latest`;

const newest = (config: Config, t: Tier) => (config.tiersAuto?.[t] !== undefined ? " (newest)" : "");

export const tierCommand: Command = {
  name: "tier",
  summary: "Show or change the model behind each tier",
  usage: USAGE,
  async run(args) {
    const config = await loadConfig();
    const [sub, tier, model] = args;
    if (!sub) {
      for (const t of TIERS) {
        console.log(`${t.padEnd(6)} ${TIER_ALIAS[t].padEnd(7)} ${`${config.tiers[t]}${newest(config, t)}`.padEnd(33)} (${TIER_ENV[t]})`);
      }
      return 0;
    }
    if (sub !== "set") throw usageError("tier", `unknown subcommand "${sub}"`, USAGE);
    if (!tier || !model) throw usageError("tier set", "expected <think|work|basic> <model-id|latest>", USAGE);
    const { applied, config: next } = await applyConfig((c) => setTierModel(c, tier, model), { skipUnchanged: true });
    const t = tier as Tier;
    console.log(`${tier} (${TIER_ALIAS[t]}) -> ${next.tiers[t]}${newest(next, t)}; re-applied ${applied} install(s)`);
    console.log(TIER_NEW_SESSIONS_NOTE);
    return 0;
  },
};
