import { CliError } from "../cli.error.ts";
import { runSwitch } from "../commands/switch.command.ts";
import { DEFAULT_DIVISION_ID, divisionAgentName } from "../config/config.divisions.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { switchTarget } from "../host/manager.switch.ts";
import { projectRootOf } from "../host/pins.ts";
import { PERSONAS } from "../roles/roles.persona.ts";
import { teamOf } from "../statusline/statusline.team.ts";
import { assignSlots, slotPersona } from "../web/lib/division.persona.ts";
import { divisionForStart } from "./divisions.service.ts";

// `claude-manager divisions --brief [division]`: what the /division slash command shows (install.slash.ts). Claude Code
// aborts the whole command when its shell command exits non-zero, so this mode always exits 0 and says what went wrong.

/** One line per division: a `*` on the project's current one, the manager's nickname, the division and its bots. */
export function briefList(config: Config, project: string): string {
  const list = config.divisions?.list ?? [];
  const slots = assignSlots(list.map((d) => d.id));
  const current = divisionForStart(config, { cwd: project }) ?? DEFAULT_DIVISION_ID;
  const rows = [
    { id: DEFAULT_DIVISION_ID, nickname: PERSONAS.manager!.nickname, name: "Default" },
    ...list.map((d) => ({ id: d.id, nickname: slotPersona(slots.get(d.id)!).nickname, name: d.name })),
  ];
  const nick = Math.max(...rows.map((r) => r.nickname.length));
  const name = Math.max(...rows.map((r) => r.name.length));
  const lines = rows.map((r) => {
    const bots = teamOf(divisionAgentName(r.id), config)?.agents.length ?? 0;
    return `${r.id === current ? "*" : " "} ${r.nickname.padEnd(nick)}  ${r.name.padEnd(name)}  ${bots} bot${bots === 1 ? "" : "s"}`;
  });
  return [...lines, "Switch: /division <name>"].join("\n");
}

/** Seams for tests. */
export interface BriefDeps {
  loadConfig?: () => Config | Promise<Config>;
  project?: string;
  out?: (text: string) => void;
  switch?: (args: string[]) => Promise<number>;
}

/** Lists the divisions, or switches to `args` and prints the result; an unknown name lists the valid ones. Always 0. */
export async function runBrief(args: string[], d: BriefDeps = {}): Promise<number> {
  const out = d.out ?? ((t: string) => console.log(t.replace(/\n$/, "")));
  const config = await (d.loadConfig ?? loadConfig)();
  const project = d.project ?? (process.env.CLAUDE_PROJECT_DIR || projectRootOf(process.cwd()));
  const name = args.filter((a) => !a.startsWith("-")).join(" ").trim();
  if (!name) {
    out(`${briefList(config, project)}\n`);
    return 0;
  }
  try {
    switchTarget(config, name);
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    out(`Unknown division "${name}". Divisions:\n${briefList(config, project)}\n`);
    return 0;
  }
  try {
    return await (d.switch ?? runSwitch)(args);
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    out(`claude-manager switch ${name}: ${err.message}\n`);
    return 0;
  }
}
