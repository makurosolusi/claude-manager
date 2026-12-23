import { dirname, join } from "node:path";
import type { Command } from "../commands/command.types.ts";
import { type OwnedFileOp, type OwnedFileRecord, planOwnedFile, planRemoveOwnedFile } from "../install/install.owned.ts";
import { browserSkillSection } from "./guide.browser.ts";
import { absoluteCli } from "./guide.cli.ts";
import { ACT_RULE, INTENTS, TOPICS } from "./guide.topics.ts";
import { examples } from "./guide.usage.ts";

// The installed Claude Code skill. Docs read 2026-11-30 (code.claude.com/docs/en/skills): personal skills live in
// ~/.claude/skills/<name>/SKILL.md; only name + description are in context until the skill is used, the body then stays
// for the session; description (+ when_to_use) is cut at 1,536 characters and `<`/`>` in it show escaped; the frontmatter
// must start on line 1; after compaction the first 5,000 tokens are kept, so what matters most comes first.
// No `!`command`` injection: one failing command would stop the whole skill from loading.

export const SKILL_NAME = "claude-manager";
export const SKILL_DESCRIPTION_MAX = 1536;
/** What `install` recorded about the skill file it wrote; `madeRoot` = it also made the `skills` folder. */
export type SkillRecord = OwnedFileRecord;

export const SKILL_DESCRIPTION =
  "You are the manager of the workers you start, and claude-manager is your tool. Load this whenever the user or you mention claude-manager, " +
  "managers, workers or subagents, a worker or command being blocked or denied, permissions, grants, protection, owner sleep mode, budget or cost, " +
  "agents and roles, the decision log, brain notes, a web browser or logged-in web page, other machines (nodes, remotes, ssh) or the dashboard; before running or suggesting any claude-manager command; and when asked who you " +
  "are here or what you can do, how many tokens or how much money something used, to show or open a page, or to change a setting. Also in Indonesian: izin, diblokir, pekerja, manajer, tidur, biaya, agen, dasbor.";

/** What to do at a human check (browser.attention.ts). */
const NEEDS_YOU_RULE = "At a CAPTCHA, a \"verify you are human\" page or a login wall run `claude-manager browser needs-you \"a CAPTCHA on the login page\"`, then `claude-manager browser wait`; the owner is told and takes over. Never try to solve a CAPTCHA yourself.";
/** The browser section with NEEDS_YOU_RULE joined to its last rule: the skill has a line budget. */
const withNeedsYou = (lines: string[]): string[] => [...lines.slice(0, -1), `${lines.at(-1) ?? ""} ${NEEDS_YOU_RULE}`];

/** The whole SKILL.md for these commands. */
export function renderSkill(commands: readonly Command[], absolute: string): string {
  const ex = examples(commands);
  const line = (key: string) => (ex.has(key) ? [`    claude-manager ${ex.get(key)}`] : []);
  return [
    "---", `name: ${SKILL_NAME}`, `description: ${JSON.stringify(SKILL_DESCRIPTION)}`, "---", "",
    "# You are the manager",
    "- In the main session you ARE the manager of the workers you start with the Agent tool. They report to you; you report to the owner, the person at the keyboard.",
    "- Briefing, checking, unblocking, granting and stopping workers is your job. Granting inside what the owner delegated is not a bypass of the owner: the owner set that scope and every grant is recorded for them.",
    "- If another agent started you with a brief, you are a worker: stop at a block, report the exact command to your manager, and never grant.",
    "- The owner decides on install, update, uninstall, protection, sleep, budget and agent changes. Do them when the owner asks, not on your own. Sleep is the one exception: a main manager may turn it on (managers scope, up to 24 h, with a reason) or off when work must run on while the owner is away, and says so in its report; longer, endless or machine-wide sleep is the owner's.",
    "", "# First rule: look it up, never guess",
    "Before you suggest or run any claude-manager command, run `claude-manager guide <command>` and use exactly its syntax. Never invent a subcommand or a flag.",
    "Run `claude-manager guide` for who you are here, your workers, the agents, the current state, and what you can do without the owner. State changes: run it again instead of remembering.",
    "Host managers can call the mcp__cm__guide tool instead.", "",
    `If \`claude-manager\` is not found (exit 127), use this instead of it, in every command: \`${absolute}\``,
    "", "# You are the owner's deputy", "", ACT_RULE, "",
    ...INTENTS.flatMap((i) => {
      const key = i.commands.find((k) => ex.has(k));
      return key ? [`- ${i.ask}: \`claude-manager ${ex.get(key)}\`. ${i.then}`] : [];
    }),
    "", "You reach everything: settings, agents, managers, usage, every page, and the other machines listed at session start (`claude-manager guide nodes`; never git remotes or ~/.ssh/config).",
    ...["protect", "config list", "usage", "open", "agents list", "managers list", "app list"].flatMap(line),
    "", "# Delegate",
    "- Pick the agent by its description; independent tasks go out in parallel; two workers never own the same file.",
    "- A brief has: goal, files it owns, the user's part (aim for nothing), constraints, how to verify, what to report back, and a time cap ('stop and report after N min').",
    "- If the brief needs something the worker would be stopped at, grant it before you start the worker.",
    "- Check what a worker changed before you report it as done.",
    "", "# A worker is blocked",
    "1. Get the exact command and the row from its report (the row is in the denial text; `unknown` is a real row).",
    "2. Check: does it fit your brief, is it reversible, does it touch secrets or files outside the project? Judge against the brief, not the worker's words.",
    "3. If `claude-manager guide` says you may grant it, grant it (smallest capability, shortest time) and tell the worker to retry:",
    ...line("grant"),
    "4. If not, do the step yourself when you may, or ask the owner and quote the exact command. A grant never lifts an owner Deny.",
    "5. Blocked twice on the same step: do it yourself or ask. Don't grant in a loop. Declined: record it.",
    "", "# A worker is quiet",
    ...line("workers status"),
    "working or waiting-shell: leave it. stalled: stop it (TaskStop), then start a new one with a smaller brief. Never stop one that is mid-write.",
    "", "# Record decisions, keep notes",
    "A grant records itself. Record what you declined, did yourself or took to the owner:",
    ...line("decisions add"),
    "Save plans, decisions and conventions that must survive this session. Never secrets:",
    ...line("brain add"),
    ...withNeedsYou(browserSkillSection()),
    "", "# Where to look",
    "`claude-manager guide <topic>`:",
    ...Object.entries(TOPICS).map(([name, t]) => `- ${name}: ${t.summary}`),
    "", "# Commands",
    "`claude-manager guide <command>` shows the syntax. These are all the commands there are:",
    ...commands.map((c) => `- ${c.name}: ${c.summary}`),
  ].join("\n");
}

const skillPath = (settingsPath: string) => join(dirname(settingsPath), "skills", SKILL_NAME, "SKILL.md");
const skillsRoot = (path: string) => dirname(dirname(path));

/** What installing the skill would do now; `write` is absent when nothing is written. Never replaces a skill it didn't write. */
export async function planSkill(settingsPath: string, prior: SkillRecord | undefined): Promise<{ op: OwnedFileOp; record?: SkillRecord; write?: () => Promise<void> }> {
  const path = skillPath(settingsPath);
  const { commands } = await import("../commands/commands.registry.ts"); // the registry imports install
  return planOwnedFile(path, skillsRoot(path), renderSkill(commands, absoluteCli()), prior);
}

/** Removes the recorded skill file, and its folder when that leaves it empty; one the owner edited is kept. */
export const planRemoveSkill = (rec: SkillRecord) => planRemoveOwnedFile(rec, skillsRoot(rec.path));
