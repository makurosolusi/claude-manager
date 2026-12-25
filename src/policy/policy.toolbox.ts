import { homedir } from "node:os";
import nodePath, { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { ID_RE, toolDir } from "../toolbox/store.paths.ts";
import type { ToolboxReach } from "../toolbox/store.types.ts";
import { baseName, type Call, shellCalls } from "./policy.shell.ts";
import { callsAt } from "./policy.telegram.ts";
import { cliTails, gitSub, RUNNERS, sedReads, underState } from "./policy.three.ts";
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

/** `{a,b}` as the words a shell makes of it; a range or a long row of braces reads as `*`. */
function braces(word: string): string[] {
  const m = /\{([^{}]*(?:,|\.\.)[^{}]*)\}/.exec(word);
  if (!m) return [word];
  const parts = m[1]!.includes(",") && word.split("{").length <= 5 ? m[1]!.split(",") : ["*"];
  return parts.flatMap((x) => braces(word.slice(0, m.index) + x + word.slice(m.index + m[0].length)));
}

/** True when the path segment is `name`, or a glob a shell could expand to it (a leading wildcard skips dot names). */
const couldBe = (segment: string, name: string) =>
  segment === name || (/[*?[]/.test(segment) && !(/^[*?[]/.test(segment) && name.startsWith(".")) && new Bun.Glob(segment).match(name));

/** The host's history hashes (toolbox.history.state.ts) and the temp name their atomic write takes: part of the store. */
const isStateFile = (name: string) => couldBe(name, "toolbox-history.json") || /^\.cm-.*(?:\.tmp$|[*?[])/.test(name);

/** Whether `path` can name the store (or something in it) or the state folder as a whole; without case (`underState`). */
function place(path: string, cwd?: string, home = process.env.HOME || homedir(), p: typeof nodePath = nodePath, dir = appDir()): "store" | "state" | null {
  const low = (s: string) => s.toLowerCase();
  let found: "state" | null = null;
  for (const word of braces(path)) {
    const rel = underState(low(word), cwd === undefined ? undefined : low(cwd), low(home), p, low(dir));
    if (rel === null) {
      if (/toolbox/i.test(word)) return "store";
      continue;
    }
    const want = p.join(low(dir), "toolbox").split(p.sep);
    const have = p.join(low(dir), rel).split(p.sep);
    const deep = have.indexOf("**");
    const parent = want.slice(0, -1);
    if (have.length === want.length && parent.every((s, i) => couldBe(have[i]!, s)) && isStateFile(have.at(-1)!)) return "store";
    if(!have.slice(0, deep < 0 ? want.length : Math.min(deep, want.length)).every((s, i) => couldBe(s, want[i]!))) continue;
    if (deep >= 0 || have.length >= want.length) return "store";
    if (have.length === want.length - 1) found = "state";
  }
  return found;
}

/** True when `path` is in the tool store, or is the store folder. */
export const isToolStore = (path: string, cwd?: string, home?: string, p?: typeof nodePath, dir?: string): boolean => place(path, cwd, home, p, dir) === "store";

/** Shell words that open, close or move between commands and write no file. */
const SYNTAX = ["cd", "pushd", "popd", "set-location", "sl", "chdir", "for", "select", "case", "done", "fi", "esac", "}", "read", ":", "true", "false", "pwd", "date"];
/** Programs that only read the files they name. A call that touches the store with any other program is refused. */
const READERS = new Set([
  ...SYNTAX, "cat", "head", "tail", "ls", "stat", "wc", "grep", "egrep", "fgrep", "cut", "nl", "od", "strings", "diff", "cmp", "test", "[", "[[",
  "shasum", "sha256sum", "md5", "md5sum", "jq", "du", "basename", "dirname", "realpath", "readlink", "echo", "printf",
  "get-content", "gc", "get-childitem", "gci", "dir", "test-path", "get-filehash", "select-string", "sls",
]);
/** Readers with an option that writes a file or starts a program: a reader only without it. */
const WRITE_OPTS: Record<string, RegExp> = {
  less: /^(?:-[a-zA-Z]*[oO]|--log)/i, more: /^(?:-[a-zA-Z]*[oO]|--log)/i, file: /^(?:-[a-zA-Z]*C|--compile)/,
  tree: /^(?:-[a-zA-Z]*o|--output)/, sort: /^(?:-[a-zA-Z]*o|--o|--compress)/, rg: /^--pre(?:=|$)/,
  find: /^-(?:delete|exec|execdir|ok|okdir|fls|fprint0?|fprintf)$/,
};
const GIT_READS = new Set(["log", "show", "diff", "status", "blame"]);
/** Programs whose words can be code that names the store in the middle of it. */
const RUNS_CODE = /^(?:bun|deno|node|python[\d.]*|ruby|perl|php|sed|[gmn]?awk)$/;
const STORE_IN_CODE = /\.claude-manager[\\/]+toolbox/i;
/** `of=x`, `--target-directory=x`, `-o/x`: the path in the word. */
const value = (w: string) => w.replace(/^(?:of=|--?[\w-]+=|-[a-zA-Z]+(?=[~/$]))/, "");

/** The call is a known reader, used in a reading form. */
function reads([head = "", ...args]: string[]): boolean {
  const name = baseName(head);
  if (name === "sed") return sedReads(args);
  if (name === "git") return GIT_READS.has(gitSub(args)) && !args.some((w) => /^--ou(?:t(?:p(?:ut?)?)?)?(?:=|$)/.test(w));
  if (/^[gmn]?awk$/.test(name)) {
    const program = args.filter((w, i) => !w.startsWith("-F") && args[i - 1] !== "-F");
    return !program.some((w) => /[>|]|system\s*\(|^-[fiEl]|^--(?:file|include|exec|load|source)/.test(w));
  }
  if (Object.hasOwn(WRITE_OPTS, name)) return !args.some((w) => WRITE_OPTS[name]!.test(w));
  return READERS.has(name);
}

/** The words that can be a path: not a commit message or a test name. */
function pathWords({ argv, raw }: Call): string[] {
  const name = baseName(argv[0] ?? "");
  const text = name === "git" && /^(?:commit|tag|merge|notes|stash)$/.test(gitSub(argv.slice(1))) ? /^(?:-[a-zA-Z]*m|--message)$/
    : name === "bun" && argv[1] === "test" ? /^(?:-t|--test-name-pattern)$/ : null;
  return text ? raw.filter((w, i) => !text.test(raw[i - 1] ?? "") && !/^--(?:message|test-name-pattern)=/.test(w)) : raw;
}

/** `cp` with the store as a source only: its destination is elsewhere, and it makes no link back. */
function copiesOut(args: string[], touches: (w: string) => boolean): boolean {
  let last = "";
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (/^(?:-[a-zA-Z]*[ls]|--(?:link|symbolic))/.test(w)) return false;
    const target = /^(?:--t[a-z-]*(?:=|$)|-[a-zA-Z]*?t)(.*)$/.exec(w);
    if (target) return !touches(target[1] || (args[i + 1] ?? ""));
    if (w === "-S" || w === "--suffix") i++;
    else if (!w.startsWith("-")) last = w;
  }
  return !touches(last);
}

/**
 * True when a shell call could write, move, delete or link into the tool store: it names the store or the whole state
 * folder, or runs from inside one, and is not a reader. `xargs` with a non-reader after such a name counts too.
 */
export function shellWritesStore(input: HookInput, cwd: string | undefined): boolean {
  const { command } = record(input.tool_input);
  if (!SHELLS.includes(String(input.tool_name)) || typeof command !== "string") return false;
  const home = process.env.HOME || homedir();
  const folders = new Map([["", cwd]]); // per subshell
  const folderOf = (group: string): string | undefined => (folders.has(group) ? folders.get(group) : folderOf(group.slice(0, Math.max(0, group.lastIndexOf(".")))));
  const held = new Set<string>(); // variables that hold a store path
  let named = false;
  for (const call of shellCalls(command, input.tool_name === "PowerShell" ? "ps" : "sh")) {
    const group = call.group ?? "";
    for (const [, at] of callsAt([call], folderOf(group), home)) {
      folders.set(group, at);
      const name = baseName(call.argv[0] ?? "");
      const touches = (w: string) => place(value(w), at) !== null || [...w.matchAll(/\$\{?(\w+)/g)].some((m) => held.has(m[1]!));
      if (call.outs.some(touches)) return true;
      const words = pathWords(call);
      const hit = words.some(touches) || call.ins.some(touches) || (RUNS_CODE.test(name) && words.some((w) => STORE_IN_CODE.test(w)));
      for (const w of call.raw) {
        const [, variable, set] = /^(\w+)=(.+)$/.exec(w) ?? [];
        if (variable && touches(set!)) held.add(variable);
      }
      if (hit && (name === "for" || name === "select")) held.add(call.argv[1] ?? "");
      const inside = at !== undefined && place(at) !== null;
      named ||= hit || inside;
      if (!call.argv.length || reads(call.argv)) continue;
      if (named && call.raw.some((w) => baseName(w) === "xargs")) return true;
      if ((hit || inside) && !(name === "cp" && copiesOut(call.argv.slice(1), touches))) return true;
    }
  }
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

export interface ToolPermitFacts { verb: "run" | "test" | "propose"; words: string[]; id?: string; version?: number; sha256?: string; reach?: ToolboxReach }
export type ToolVerdict = { deny: string; rule: string } | { caps: Capability[]; permit?: ToolPermitFacts };

const refuse = (rule: string, why: string): ToolVerdict => ({ deny: `claude-manager: ${why}`, rule: `agent:tool-${rule}` });
const PLAIN = "run it as a command of its own: `claude-manager tools run|test|propose` with plain words or simple quotes, no pipe, `&&`, redirect, variable or prefix, in the Bash tool.";

const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** As strict as the store's `isReach` (store.schema.ts), which the hook does not import: it pulls in the scrubbers. */
const isReach = (r: unknown): r is ToolboxReach => {
  const { project, network, hosts, secrets } = record(r);
  return ["none", "read", "change"].includes(project as string) && typeof network === "boolean"
    && isTexts(hosts) && isTexts(secrets) && secrets.every((s) => /^[A-Za-z0-9_*-]{1,80}$/.test(s));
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
  const usage = verb === "run" ? "`claude-manager tools run <id> [--version n] -- [args...]`" :"`claude-manager tools test <id> [--version n]`";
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
  const found = findGated(shellCalls(command, tool === "PowerShell" ? "ps" : "sh"));
  if (!found) return null;
  if (found.hidden) return refuse("form", PLAIN);
  const { verb } = found;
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
