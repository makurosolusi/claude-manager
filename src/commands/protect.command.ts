import { loadConfig } from "../config/config.store.ts";
import { applyPolicy, policyHome, PROTECTION_LINE } from "../policy/policy.apply.ts";
import { isProtect } from "../policy/policy.presets.ts";
import { setProtect } from "../policy/policy.service.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager protect [ask|manager|off]

  protect            Show the mode
  protect off        The default: claude-manager never asks, denies or prompts. It only records push/release,
                     recursive folder delete and secret files (claude-manager policy audit)
  protect ask        Those three, and changing this protection, ask you first: every agent, every permission mode
  protect manager    The same, but a worker is sent to its manager, which can grant it; your own session asks you

Everything else is always left to Claude Code's own permission mode. A seat belt, not a sandbox: it reads what a
command says, and an agent that hides what it runs is not caught.`;

export const protectCommand: Command = {
  name: "protect",
  summary: "Ask before push, folder delete and secret files: ask, manager or off (default)",
  usage: USAGE,
  async run([mode, ...rest]) {
    const policy = (await loadConfig()).policy;
    if (mode === undefined) return console.log(PROTECTION_LINE[policy?.enabled ? (policy.protect ?? "off") : "off"]), 0;
    if (!isProtect(mode) || rest.length) throw usageError("protect", `expected ask, manager or off`, USAGE);
    await applyPolicy((c, m) => setProtect(c, mode, policyHome(m) ?? undefined));
    console.log(PROTECTION_LINE[mode]);
    return 0;
  },
};
