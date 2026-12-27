import nodePath, { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { ID_RE } from "../toolbox/store.paths.ts";
import type { ToolboxReach } from "../toolbox/store.types.ts";
import { baseName, type Call, shellCalls } from "./policy.shell.ts";
import { cliTails, RUNNERS } from "./policy.three.ts";
import { shadowed } from "./policy.toolbox.roles.ts";
import { braces, SHELLS } from "./policy.toolbox.store.ts";
import { judgeNeed, judgeReview, lookup, record, refuse, type ToolPermitFacts, type ToolVerdict } from "./policy.toolbox.verbs.ts";
import { absDir } from "./policy.eval.paths.ts";
import type { Capability, HookInput, PolicyEnv, PolicyFs } from "./policy.types.ts";

export type { ToolPermitFacts, ToolVerdict };

// The shared toolbox: who may start which tool (nobody writes its store: policy.toolbox.store.ts). Judged on every
// protection level. Limits: a verb built at run time or held in a variable and a script file are not seen; a CLI call the
// hook cannot read gets no permit, so the host runs nothing for it. Hook fast path: light imports only.

const GATED = ["run", "test", "propose", "review", "need", "approve", "share", "archive", "restore"];
const OWNER_ONLY = ["approve", "share", "archive", "restore"];
/** The one role that may use a verb. */
export const ONLY_ROLE: Record<string, string> = { propose: "toolsmith", review: "reviewer" };
const HELP = ["--help", "-h"];

export interface Word { text: string; bare: boolean }

/** Characters that make a shell do more than pass words on. */
const SPECIAL = ";|&<>$`~*?[{()#!\\";

/** The words of one plain command: bare words and simple quotes. Null for anything a shell could read otherwise. */
export function plainWords(command: string): Word[] | null {
  const text = command.trim();
  const out: Word[] = [];
  let word: Word | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const prev = word as Word | null; // TS narrows a self-assigned loop variable to never
    if (c === " " || c === "\t") {
      if (word) out.push(word);
      word = null;
    } else if (c < " ") return null;
    else if (c === "'" || c === '"') {
      const close = text.indexOf(c, i + 1);
      if (close < 0) return null;
      const inside = text.slice(i + 1, close);
      // eslint-disable-next-line no-control-regex
      if (/[\x00-\x08\x0a-\x1f]/.test(inside) || (c === '"' && /[$`\\!]/.test(inside))) return null;
      word = { text: (prev?.text ?? "") + inside, bare: false };
      i = close;
    } else {
      // zsh expands a leading `=name` to a program's path.
      if (SPECIAL.includes(c) || (c === "=" && !word)) return null;
      word = { text: (prev?.text ?? "") + c, bare: prev?.bare ?? true };
    }
  }
  if (word) out.push(word);
  return out;
}

/** The gated verb one CLI call names (`tools <verb>`), in whatever position a shell would hide it. */
function gatedVerb(words: string[], raw: string[]): string | null {
  if (words[0] !== "tools") return null;
  const verb = words[1] ?? "";
  if (words.length === 3 && HELP.includes(words[2]!)) return null;
  if (GATED.includes(verb)) return verb;
  // Options first, a verb from a variable or a glob, or words fed by xargs: unreadable.
  if (verb.startsWith("-")) return words.find((w) => GATED.includes(w)) ?? null;
  return /[$`*?[{]/.test(verb) || (!verb && raw.some((w) => baseName(w) === "xargs")) ? "run" : null;
}

/** The strings in a call that a shell or runner really executes: `env -S`, and a runner's `-c`, `--call` or `exec`. */
function executed(words: string[]): { script: string; hidden: boolean }[] {
  const env = words.some((w) => baseName(w) === "env");
  const runner = words.some((w) => RUNNERS.has(baseName(w)));
  return words.flatMap((w, i): { script: string; hidden: boolean }[] => {
    const split = env ? /^(?:-S|--split-string)(?:=?(.+))?$/.exec(w) : null;
    if (split) return [{ script: split[1] ?? words[i + 1] ?? "", hidden: true }];
    const call = runner ? /^(?:-[a-zA-Z]*c|--call|exec)(?:=(.+))?$/.exec(w) : null;
    return call ? [{ script: call[1] ?? words[i + 1] ?? "", hidden: false }] : [];
  });
}

interface Gated { verb: string; hidden: boolean }

/** The first gated verb any call names; `hidden` when braces, `xargs` or `env -S` put the words together. */
function findGated(calls: Call[], inHidden = false): Gated | null {
  for (const call of calls) {
    const words = call.raw.flatMap(braces);
    const xargs = words.some((w) => baseName(w) === "xargs");
    const spelled = cliTails(call.raw);
    for (const tail of cliTails(words)) {
      const verb = gatedVerb(tail, words);
      // A verb that only brace expansion spells is hidden; braces in a tool's own arguments are not.
      if (verb) return { verb, hidden: inHidden || xargs || !spelled.some((t) => t[0] === "tools" && gatedVerb(t, call.raw) === verb) };
      // The verb itself comes from xargs or its placeholder.
      if (tail[0] === "{}" || (xargs && (!tail.length || (tail[0] === "tools" && (!tail[1] || tail[1] === "{}"))))) return { verb: "run", hidden: true };
    }
    for (const e of executed(words)) {
      const found = findGated(shellCalls(e.script), inHidden || xargs || e.hidden);
      if (found) return found;
    }
  }
  return null;
}

const PLAIN = "run it as a command of its own: `claude-manager tools run|test|propose|review|need` with plain words or simple quotes, no pipe, `&&`, redirect, variable or prefix, in the Bash tool.";

/**
 * What a tool's declared reach asks of its caller. A test runs on an empty scratch project, so it changes nothing; the
 * toolsmith and reviewer (`judges`) test a network tool without `web`, since the host gives them only pass or fail.
 */
function capsOf({ project, network, secrets }: ToolboxReach, verb: "run" | "test", judges: boolean): Capability[] {
  const files: Capability[] = verb === "test" ? [] : project === "read" ? ["read"] : project === "change" ? ["edit", "delete"] : [];
  const online = network && !(judges && verb === "test");
  return [...files, ...(online ? (["web"] as const) : []), ...(secrets.length ? (["secrets"] as const) : [])];
}

/** `run <id> [--version n] -- …` and `test <id> [--version n]`. Unnamed, a run takes the shared version and a test the newest. */
function judgeStart(verb: "run" | "test", words: string[], fs: PolicyFs, judges: boolean): ToolVerdict {
  const dash = words.indexOf("--");
  const head = words.slice(1, verb === "run" ? dash : words.length);
  const [id = "", flag, n] = head;
  const shaped = (verb === "test" || dash > 0) && (head.length === 1 || (head.length === 3 && flag === "--version" && /^[1-9]\d{0,8}$/.test(n!)));
  const usage = verb === "run" ? "`claude-manager tools run <id> [--version n] -- [args...]`" :"`claude-manager tools test <id> [--version n]`";
  if (!shaped || !ID_RE.test(id)) return refuse("usage", `use ${usage}.`);
  const got = lookup(id, n !== undefined ? Number(n) : verb === "run" ? "live" : "newest", fs);
  if ("refused" in got) return got.refused;
  const { version, sha256, reach } = got.found;
  return { caps: capsOf(reach, verb, judges), permit: { verb, words, id, version, sha256, reach } };
}

/** The installed binary is how hooks name the CLI when it is not on PATH. */
const isOurCli = (word: Word) => word.text === "claude-manager" || word.text === join(appDir(), "bin", "claude-manager");

function judge(input: HookInput, main: boolean, fs: PolicyFs, env: PolicyEnv): ToolVerdict | null {
  const tool = String(input.tool_name);
  const { command } = record(input.tool_input);
  if (!SHELLS.includes(tool) || typeof command !== "string") return null;
  const found = findGated(shellCalls(command, tool === "PowerShell" ? "ps" : "sh"));
  if (!found) return null;
  if (found.hidden) return refuse("form", PLAIN);
  const { verb } = found;
  if (OWNER_ONLY.includes(verb)) return refuse("owner", `\`tools ${verb}\` is never an agent's step. Report what should change and go on.`);
  const role = ONLY_ROLE[verb];
  if (role && (main || input.agent_type !== role)) return refuse("role", `only a ${role} worker may use \`tools ${verb}\`. ${main ? `Start a ${role} for it.` : "Report it to your manager."}`);
  const shadow = role ? shadowed(role, absDir(input.cwd), env, fs) : null;
  if (shadow) return shadow;
  const plain = tool === "PowerShell" ? null : plainWords(command);
  const [cli, group, sub] = plain ?? [];
  if (!cli || !isOurCli(cli) || group?.text !== "tools" || !group.bare || sub?.text !== verb || !sub.bare) return refuse("form", PLAIN);
  const words = plain!.slice(2).map((w) => w.text);
  if (verb === "run" || verb === "test") return judgeStart(verb, words, fs, !main && Object.values(ONLY_ROLE).includes(String(input.agent_type)));
  if (verb === "review") return judgeReview(words, fs);
  if (verb === "need") return judgeNeed(words);
  if (verb !== "propose") return { caps: [] };
  const [, folder = "", why, text] = words;
  if (words.length !== 4 || !nodePath.isAbsolute(folder) || why !== "--why" || !text) return refuse("usage", "use `claude-manager tools propose <absolute folder> --why \"<text>\"`.");
  return { caps: [], permit: { verb, words } };
}

const judged = new WeakMap<HookInput, ToolPermitFacts>();

/** The verdict on a gated toolbox command, null for every other call. What it read is kept for `judgedPermit`. */
export function judgeToolbox(input: HookInput, main: boolean, fs: PolicyFs, env: PolicyEnv): ToolVerdict | null {
  const verdict = judge(input, main, fs, env);
  if (verdict && "permit" in verdict && verdict.permit) judged.set(input, verdict.permit);
  return verdict;
}

/** The facts `decide` judged for this input: a permit carries exactly what was checked, never a second read. */
export const judgedPermit = (input: HookInput): ToolPermitFacts | undefined => judged.get(input);
