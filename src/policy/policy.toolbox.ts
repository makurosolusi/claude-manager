import { homedir } from "node:os";
import nodePath, { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { ID_RE, toolDir } from "../toolbox/store.paths.ts";
import type { ToolboxReach } from "../toolbox/store.types.ts";
import { baseName, type Call, shellCalls } from "./policy.shell.ts";
import { callsAt } from "./policy.telegram.ts";
import { cliTails, deletesFolder, MOVERS, RUNNERS, underState, writesFile } from "./policy.three.ts";
import type { Capability, HookInput, PolicyFs, PolicyResult } from "./policy.types.ts";

// The shared toolbox: who may start which tool, and nobody writes its store. Judged on every protection level.
// Limits: a path or verb built at run time or held in a variable, a script file and a link that existed before are not
// seen; a CLI call the hook cannot read gets no permit, so the host runs nothing for it. Hook fast path: light imports only.

const SHELLS = ["Bash", "Monitor", "PowerShell"];
const GATED = ["run", "test", "propose", "review", "approve", "share", "archive", "restore"];
const OWNER_ONLY = ["approve", "share", "archive", "restore"];
const ONLY_ROLE: Record<string, string> = { propose: "toolsmith", review: "reviewer" };
const HELP = ["--help", "-h"];

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// ---- the store ----

/** True when `path` is in the tool store, or is the store folder; without case, Windows spellings included (`underState`). */
export function isToolStore(path: string, cwd?: string, home = process.env.HOME || homedir(), p: typeof nodePath = nodePath, dir = appDir()): boolean {
  const low = (s: string) => s.toLowerCase();
  const rel = underState(low(path), cwd === undefined ? undefined : low(cwd), low(home), p, low(dir));
  if (rel === null) return /toolbox/i.test(path);
  const first = rel.split(/[\\/]/)[0]!;
  return first === "toolbox" || (/[*?[{]/.test(first) && new Bun.Glob(first).match("toolbox"));
}

/** Programs that only read the files they name, beyond the ones `writesFile` knows. */
const ALSO_READS = new Set(["cut", "nl", "od", "strings", "sort"]);
const GIT_READS = new Set(["log", "show", "diff", "status", "blame"]);
const FIND_WRITES = /^-(?:delete|exec|execdir|ok|okdir|fls|fprint0?|fprintf)$/;
const RUNS_CODE = /^(?:bun|deno|node|python[\d.]*|ruby|perl|php)$/;
const STORE_IN_CODE = /\.claude-manager[\\/]+toolbox/i;
/** `of=x`, `--target-directory=x`, `-o/x`: the path in the word. */
const value = (w: string) => w.replace(/^(?:of=|--?[\w-]+=|-[a-zA-Z](?=[~/$]))/, "");

function writesStore(call: Call, cwd: string | undefined): boolean {
  const { argv } = call;
  const name = baseName(argv[0] ?? "");
  const args = argv.slice(1);
  const is = (w: string) => isToolStore(value(w), cwd);
  if (call.outs.some((w) => isToolStore(w, cwd))) return true;
  if (ALSO_READS.has(name) && !args.some((w) => /^(?:-o|--output)/.test(w))) return false;
  // Moving or deleting the state folder takes the store with it.
  if ((MOVERS.has(name) || deletesFolder(call)) && args.some((w) => underState(w, cwd) === "")) return true;
  if (name === "git") return !args.some((w) => GIT_READS.has(w)) && args.some(is);
  if (name === "find") return args.some((w) => FIND_WRITES.test(w)) && args.some(is);
  if (name === "cp" && args.some((w, i) => (args[i - 1] === "-t" || w.startsWith("--target-directory=")) && is(w))) return true;
  if (RUNS_CODE.test(name) && args.some((w) => STORE_IN_CODE.test(w))) return true;
  return writesFile({ ...call, outs: [] }, is);
}

/** True when a shell call writes, moves, deletes or links into the tool store. */
export function shellWritesStore(input: HookInput, cwd: string | undefined): boolean {
  const { command } = record(input.tool_input);
  if (!SHELLS.includes(String(input.tool_name)) || typeof command !== "string") return false;
  const calls = shellCalls(command, input.tool_name === "PowerShell" ? "ps" : "sh");
  for (const [call, at] of callsAt(calls, cwd, process.env.HOME || homedir())) if (writesStore(call, at)) return true;
  return false;
}

export const storeDeny = (row: string): PolicyResult => ({
  decision: "deny", row, cap: null, rule: "agent:tool-store",
  reason: "claude-manager: the tool store is never written directly. Read it freely; to change a tool, give the need to the toolsmith, who uses `claude-manager tools propose`.",
});

// ---- the commands ----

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

/** The first gated verb any call of the command names, also behind launchers and in a runner's `-c` string. */
function findGated(calls: Call[]): string | null {
  for (const call of calls) {
    for (const words of cliTails(call.raw)) {
      const verb = gatedVerb(words, call.raw);
      if (verb) return verb;
    }
    if (!call.raw.some((w) => RUNNERS.has(baseName(w)))) continue;
    for (const w of call.raw.filter((x) => /\s/.test(x))) {
      const verb = findGated(shellCalls(w));
      if (verb) return verb;
    }
  }
  return null;
}

export interface ToolPermitFacts { verb: "run" | "test" | "propose"; words: string[]; id?: string; version?: number; sha256?: string; reach?: ToolboxReach }
export type ToolVerdict = { deny: string; rule: string } | { caps: Capability[]; permit?: ToolPermitFacts };

const refuse = (rule: string, why: string): ToolVerdict => ({ deny: `claude-manager: ${why}`, rule: `agent:tool-${rule}` });
const PLAIN = "run it as a command of its own: `claude-manager tools <verb> …` with plain words or simple quotes, no pipe, `&&`, redirect, variable or prefix, in the Bash tool.";

const isReach = (r: unknown): r is ToolboxReach => {
  const { project, network, secrets } = record(r);
  return ["none", "read", "change"].includes(project as string) && typeof network === "boolean" && Array.isArray(secrets);
};

interface Version { version: number; sha256: string; reach: ToolboxReach }

/** The version as its "created" line recorded it (newest without `wanted`); null when there is no readable record. */
function recorded(id: string, wanted: number | undefined, fs: PolicyFs): Version | null {
  let found: Version | null = null;
  const text = fs.readText(join(toolDir(id), "history.jsonl")) ?? "";
  for (const line of text.split("\n")) {
    if (!line) continue;
    let e: Record<string, unknown>;
    try {
      e = record(JSON.parse(line));
    } catch (err) {
      if (err instanceof SyntaxError) continue; // the store skips damaged lines too
      throw err;
    }
    const { version, sha256, reach } = e;
    if (e.event !== "created" || e.id !== id || !Number.isSafeInteger(version) || typeof sha256 !== "string" || !isReach(reach)) continue;
    const v = version as number;
    if (wanted === undefined ? !found || v > found.version : !found && v === wanted) found = { version: v, sha256, reach };
  }
  return found;
}

/** What a tool's declared reach asks of its caller. A test runs on an empty scratch project, so it changes nothing. */
function capsOf({ project, network, secrets }: ToolboxReach, verb: "run" | "test"): Capability[] {
  const files: Capability[] = verb === "test" ? [] : project === "read" ? ["read"] : project === "change" ? ["edit", "delete"] : [];
  return [...files, ...(network ? (["web"] as const) : []), ...(secrets.length ? (["secrets"] as const) : [])];
}

/** `run <id> [--version n] -- …` and `test <id> [--version n]`. */
function judgeStart(verb: "run" | "test", words: string[], fs: PolicyFs): ToolVerdict {
  const dash = words.indexOf("--");
  const head = words.slice(1, verb === "run" ? dash : words.length);
  const [id = "", flag, n] = head;
  const shaped = (verb === "test" || dash > 0) && (head.length === 1 || (head.length === 3 && flag === "--version" && /^[1-9]\d{0,8}$/.test(n!)));
  const usage = verb === "run" ? "`claude-manager tools run <id> [--version n] -- <args>`" : "`claude-manager tools test <id> [--version n]`";
  if (!shaped || !ID_RE.test(id)) return refuse("usage", `use ${usage}.`);
  let found: Version | null;
  try {
    found = recorded(id, n === undefined ? undefined : Number(n), fs);
  } catch (err) {
    return refuse("broken", `tool ${id} cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}). Go on without it and report this.`);
  }
  if (!found) return refuse("unknown", `no readable record of tool ${id}${n ? ` version ${n}` : ""}. See \`claude-manager tools list\`.`);
  return { caps: capsOf(found.reach, verb), permit: { verb, words, id, version: found.version, sha256: found.sha256, reach: found.reach } };
}

/** The installed binary is how hooks name the CLI when it is not on PATH. */
const isOurCli = (word: Word) => word.text === "claude-manager" || word.text === join(appDir(), "bin", "claude-manager");

function judge(input: HookInput, main: boolean, fs: PolicyFs): ToolVerdict | null {
  const tool = String(input.tool_name);
  const { command } = record(input.tool_input);
  if (!SHELLS.includes(tool) || typeof command !== "string") return null;
  const verb = findGated(shellCalls(command, tool === "PowerShell" ? "ps" : "sh"));
  if (!verb) return null;
  if (OWNER_ONLY.includes(verb)) return refuse("owner", `\`tools ${verb}\` is never an agent's step. Report what should change and go on.`);
  const role = ONLY_ROLE[verb];
  if (role && (main || input.agent_type !== role)) return refuse("role", `only a ${role} worker may use \`tools ${verb}\`. ${main ? `Start a ${role} for it.` : "Report it to your manager."}`);
  const plain = tool === "PowerShell" ? null : plainWords(command);
  const [cli, group, sub] = plain ?? [];
  if (!cli || !isOurCli(cli) || group?.text !== "tools" || !group.bare || sub?.text !== verb || !sub.bare) return refuse("form", PLAIN);
  const words = plain!.slice(2).map((w) => w.text);
  if (verb === "run" || verb === "test") return judgeStart(verb, words, fs);
  if (verb !== "propose") return { caps: [] };
  const [, folder = "", why, text] = words;
  if (words.length !== 4 || !nodePath.isAbsolute(folder) || why !== "--why" || !text) return refuse("usage", "use `claude-manager tools propose <absolute folder> --why \"<text>\"`.");
  return { caps: [], permit: { verb, words } };
}

const judged = new WeakMap<HookInput, ToolPermitFacts>();

/** The verdict on a gated toolbox command, null for every other call. What it read is kept for `judgedPermit`. */
export function judgeToolbox(input: HookInput, main: boolean, fs: PolicyFs): ToolVerdict | null {
  const verdict = judge(input, main, fs);
  if (verdict && "permit" in verdict && verdict.permit) judged.set(input, verdict.permit);
  return verdict;
}

/** The facts `decide` judged for this input: a permit carries exactly what was checked, never a second read. */
export const judgedPermit = (input: HookInput): ToolPermitFacts | undefined => judged.get(input);
