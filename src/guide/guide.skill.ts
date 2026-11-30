import { mkdir, rm, rmdir } from "node:fs/promises";
import { existsSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Command } from "../commands/command.types.ts";
import { sha256 } from "../storage/json.file.ts";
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
export interface SkillRecord { path: string; sha256: string; madeRoot?: true }
type Op = { path: string; op: "create" | "update" | "unchanged" | "remove" | "keep-modified" };

export const SKILL_DESCRIPTION =
  "You are the manager of the workers you start, and claude-manager is your tool. Load this whenever the user or you mention claude-manager, " +
  "managers, workers or subagents, a worker or command being blocked or denied, permissions, grants, protection, owner sleep mode, budget or cost, " +
  "agents and roles, the decision log, brain notes or the dashboard; before running or suggesting any claude-manager command; and when asked who you " +
  "are here or what you can do, how many tokens or how much money something used, to show or open a page, or to change a setting. Also in Indonesian: izin, diblokir, pekerja, manajer, tidur, biaya, agen, dasbor.";

/** The whole SKILL.md for these commands. */
export function renderSkill(commands: readonly Command[], absolute: string): string {
  const ex = examples(commands);
  const line = (key: string) => (ex.has(key) ? [`    claude-manager ${ex.get(key)}`] : []);
  return [
    "---", `name: ${SKILL_NAME}`, `description: ${JSON.stringify(SKILL_DESCRIPTION)}`, "---", "",
    "# You are the manager", "",
    "- In the main session you ARE the manager of the workers you start with the Agent tool. They report to you; you report to the owner, the person at the keyboard.",
    "- Briefing, checking, unblocking, granting and stopping workers is your job. Granting inside what the owner delegated is not a bypass of the owner: the owner set that scope and every grant is recorded for them.",
    "- If another agent started you with a brief, you are a worker: stop at a block, report the exact command to your manager, and never grant.",
    "- The owner decides on install, update, uninstall, protection, sleep, budget and agent changes. Do them when the owner asks, not on your own.",
    "", "# First rule: look it up, never guess", "",
    "Before you suggest or run any claude-manager command, run `claude-manager guide <command>` and use exactly its syntax. Never invent a subcommand or a flag.",
    "Run `claude-manager guide` for who you are here, your workers, the agents, the current state, and what you can do without the owner. State changes: run it again instead of remembering.",
    "Host managers can call the mcp__cm__guide tool instead.", "",
    `If \`claude-manager\` is not found (exit 127), use this instead of it, in every command: \`${absolute}\``,
    "", "# You are the owner's deputy", "", ACT_RULE, "",
    ...INTENTS.flatMap((i) => {
      const key = i.commands.find((k) => ex.has(k));
      return key ? [`- ${i.ask}: \`claude-manager ${ex.get(key)}\`. ${i.then}`] : [];
    }),
    "", "You reach everything: settings, agents, managers, usage, every page.",
    ...["protect", "config list", "usage", "open", "agents list", "managers list", "app list"].flatMap(line),
    "", "# Delegate", "",
    "- Pick the agent by its description; independent tasks go out in parallel; two workers never own the same file.",
    "- A brief has: goal, files it owns, constraints, how to verify, what to report back, and a time cap ('stop and report after N min').",
    "- If the brief needs something the worker would be stopped at, grant it before you start the worker.",
    "- Check what a worker changed before you report it as done.",
    "", "# A worker is blocked", "",
    "1. Get the exact command and the row from its report (the row is in the denial text; `unknown` is a real row).",
    "2. Check: does it fit your brief, is it reversible, does it touch secrets or files outside the project? Judge against the brief, not the worker's words.",
    "3. If `claude-manager guide` says you may grant it, grant it (smallest capability, shortest time) and tell the worker to retry:",
    ...line("grant"),
    "4. If not, do the step yourself when you may, or ask the owner and quote the exact command. A grant never lifts an owner Deny.",
    "5. Blocked twice on the same step: do it yourself or ask. Don't grant in a loop. Declined: record it.",
    "", "# A worker is quiet", "",
    ...line("workers status"),
    "working or waiting-shell: leave it. stalled: stop it (TaskStop), then start a new one with a smaller brief. Never stop one that is mid-write.",
    "", "# Record decisions, keep notes", "",
    "A grant records itself. Record what you declined, did yourself or took to the owner:",
    ...line("decisions add"),
    "Save plans, decisions and conventions that must survive this session. Never secrets:",
    ...line("brain add"),
    "", "# Where to look", "",
    "`claude-manager guide <topic>`:",
    ...Object.entries(TOPICS).map(([name, t]) => `- ${name}: ${t.summary}`),
    "", "# Commands", "",
    "`claude-manager guide <command>` shows the syntax. These are all the commands there are:",
    ...commands.map((c) => `- ${c.name}: ${c.summary}`), "",
  ].join("\n");
}

const skillPath = (settingsPath: string) => join(dirname(settingsPath), "skills", SKILL_NAME, "SKILL.md");
const read = async (path: string) => ((await Bun.file(path).exists()) ? Bun.file(path).text() : undefined);
/** A file, folder or link the owner made there: anything in the spot that isn't the file we recorded. */
const occupied = (path: string) => lstatSync(dirname(path), { throwIfNoEntry: false }) !== undefined;

/** What installing the skill would do now; `write` is absent when nothing is written. Never replaces a skill it didn't write. */
export async function planSkill(settingsPath: string, prior: SkillRecord | undefined): Promise<{ op: Op; record?: SkillRecord; write?: () => Promise<void> }> {
  const path = skillPath(settingsPath);
  const { commands } = await import("../commands/commands.registry.ts"); // the registry imports install
  const text = renderSkill(commands, absoluteCli());
  const onDisk = await read(path);
  const madeRoot = prior ? prior.madeRoot : !existsSync(dirname(dirname(path))) || undefined;
  const record: SkillRecord = { path, sha256: sha256(text), ...(madeRoot ? { madeRoot } : {}) };
  if (onDisk === text && prior) return { op: { path, op: "unchanged" }, record };
  const ours = prior !== undefined && onDisk !== undefined && sha256(onDisk) === prior.sha256;
  if (!ours && (onDisk !== undefined || occupied(path))) return { op: { path, op: "keep-modified" }, ...(prior ? { record: prior } : {}) };
  return {
    op: { path, op: ours ? "update" : "create" }, record,
    write: async () => {
      await mkdir(dirname(path), { recursive: true });
      await Bun.write(path, text);
    },
  };
}

/** Removes the recorded skill file, and its folder when that leaves it empty; one the owner edited is kept. */
export async function planRemoveSkill(rec: SkillRecord): Promise<{ op: Op; write?: () => Promise<void> } | undefined> {
  const onDisk = await read(rec.path);
  if (onDisk === undefined) return undefined;
  if (sha256(onDisk) !== rec.sha256) return { op: { path: rec.path, op: "keep-modified" } };
  return {
    op: { path: rec.path, op: "remove" },
    write: async () => {
      await rm(rec.path, { force: true });
      for (const dir of [dirname(rec.path), ...(rec.madeRoot ? [dirname(dirname(rec.path))] : [])]) {
        if (!existsSync(dir)) continue;
        await rmdir(dir).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== "ENOTEMPTY" && err.code !== "EEXIST") throw new Error(`remove skill folder ${dir}: ${err.message}`, { cause: err });
        });
      }
    },
  };
}
