import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { SECRET_CODE_NAMES } from "../secrets/secrets.names.ts";
import { isPlainDevLine } from "./policy.plain.line.ts";
import { baseName, type Call, type Dialect } from "./policy.shell.ts";
import { RUNNERS } from "./policy.three.ts";

// Does a shell line execute code that reads the vault, the people chat or the identity keys (SECRET_CODE_NAMES)? One
// principle: the line names, or can expand to, such a module AND something in it may execute that module (#317, #332).
// Test files are named after the modules they test and run on a temp HOME, so a test file's name alone is free. Not seen:
// an import through a helper file, a file past SCRIPT_READ_MAX, a program a config names (bunfig after `cd`, git's
// diff.external), a name built at run time. Hook fast path: light imports only.

export const RUNTIMES = /^(?:bun|bunx|deno|node|npx|tsx|python[\d.]*|ruby|perl|php|osascript)$/i;
/** More programs that run a TypeScript or JavaScript file; only as the program itself, not as a word of another command. */
const FILE_RUNNERS = /^(?:nodejs|ts-node(?:-\w+)*|tsm|esno|jiti|vite-node|babel-node|swc-node|nodemon|electron)$/;
/** Their `test` and `run test` verbs are a test run; `tsx test x` runs a file. */
const TEST_RUNNERS = new Set(["bun", "deno", "npm", "pnpm", "yarn"]);
/** Largest script file read to look for a protected name; a bigger one is read up to this size. */
const SCRIPT_READ_MAX = 512 * 1024;
/** A longer shell pattern given to a runner is not tried: it counts as a match. */
const MAX_PATTERN = 4000;

const alternatives = (names: readonly string[]) => `(?<![\\w-])(?:${names.map((n) => n.replaceAll(".", "\\.")).join("|")})(?![\\w-])`;
/** Module names (`people.store`); the other names are helpers (`readDeviceMap`). */
const MODULES = SECRET_CODE_NAMES.filter((n) => n.includes("."));
const NAME_RE = new RegExp(alternatives(SECRET_CODE_NAMES));
/** macOS and Windows disks ignore case, so a module's name does too; a helper's does not. */
const MODULE_RE = new RegExp(alternatives(MODULES), "i");
/** Not followed by `.test.ts`: the module, not its test file. */
const NOT_TEST = "(?!\\.(?:[\\w-]+\\.)*(?:test|spec)\\.)";
const CODE_RE = new RegExp(alternatives(SECRET_CODE_NAMES) + NOT_TEST);
const CODE_MODULE_RE = new RegExp(alternatives(MODULES) + NOT_TEST, "i");
/** A word that is a module's path or name, and its extension if any. */
const MODULE_PATH_RE = new RegExp(`(?:^|[\\\\/])(?:${MODULES.map((n) => n.replaceAll(".", "\\.")).join("|")})(\\.[cm]?[jt]sx?)?$`, "i");
const MODULE_FILES = MODULES.flatMap((n) => [n.toLowerCase(), `${n.toLowerCase()}.ts`]);

const names = (text: string) => NAME_RE.test(text) || MODULE_RE.test(text);
const namesCode = (text: string) => CODE_RE.test(text) || CODE_MODULE_RE.test(text);
const isTestDir = (word: string) => /(?:^|[\\/])tests?[\\/][^\\/]*$/.test(word);

/**
 * True when the shell can complete `word` (`*`, `?`, `[…]`, `{…}`, a variable) to a protected module's file. A pattern
 * without a letter of the name (`src/*.ts`) counts only when `loaded`: the word is the file that is run.
 */
function expandsToModule(word: string, loaded: boolean): boolean {
  if (!/[*?[{$]/.test(word) || /[\s'"`;]/.test(word)) return false;
  if (word.length > MAX_PATTERN) return true;
  const pattern = word.replace(/\$(?:\{[^}]*\}|\(\)|\w+)?/g, "*").toLowerCase();
  const any = loaded && /[*?[]|\{(?!\w+\})/.test(word); // `bun $SCRIPT` is not a guess at a name
  return [pattern, ...(pattern.includes("{") ? pattern.split(/[{},]/) : [])].some((p) => {
    const base = p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1).replace(/^!+/, "");
    if (!/[*?[{]/.test(base) || !(any || /[a-z]/.test(base.replace(/\.\w{2,3}$/, "")))) return false;
    const glob = new Bun.Glob(base);
    return MODULE_FILES.some((f) => glob.match(f));
  });
}

/** True when `word` is a file (resolved against `cwd`) that names a protected module or helper. Unreadable: not seen. */
function fileNames(word: string, cwd: string | undefined): boolean {
  if (/[\s$`]/.test(word)) return false;
  const path = isAbsolute(word) ? word : cwd ? join(cwd, word) : null;
  if (!path) return false;
  try {
    return statSync(path).isFile() && names(readFileSync(path).subarray(0, SCRIPT_READ_MAX).toString("utf8"));
  } catch {
    return false; // missing or unreadable: an ordinary word, not a script this hook can read (a known limit, as above)
  }
}

/** The runner of a call and the words after it; null when it runs no code. `test`: a test run (`bun test`, `npm run test`). */
function runnerOf(call: Call): { args: string[]; test: boolean } | null {
  if (FILE_RUNNERS.test(baseName(call.argv[0] ?? ""))) return { args: call.argv.slice(1), test: false };
  const words = call.raw.map(baseName);
  const at = words.findIndex((w) => RUNTIMES.test(w) || RUNNERS.has(w));
  if (at < 0) return null;
  const verb = words[at + 1] === "run" ? at + 2 : at + 1;
  const test = words[verb] === "test" && TEST_RUNNERS.has(words[at]!);
  return { args: call.raw.slice(test ? verb + 1 : at + 1), test };
}
const runsCode = (call: Call) => runnerOf(call)?.test === false;

/** Options whose value is a file the runner loads: as the next word, or glued to the option. */
const LOAD_OPTION = /^(?:-r|-c|--(?:require|preload|import|config|loader|experimental-loader))$/;
const LOAD_GLUED = /^(?:-r=?(?=[\w./~])|-c=|--(?:require|preload|import|config|loader|experimental-loader)=)/;

/** One call that runs or loads a protected module: by a file whose text names one, by a word that expands to one, or as a test run's input. */
export function callRunsSecret(call: Call, cwd: string | undefined): boolean {
  const runner = runnerOf(call);
  if (!runner) return false;
  const { args, test } = runner;
  if (!test && call.raw.slice(1).some((w) => !w.startsWith("-") && fileNames(w, cwd))) return true;
  const loads = (file: string) => names(file) || expandsToModule(file, true) || fileNames(file, cwd);
  let script = !test; // the first plain word is the file that runs
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (LOAD_OPTION.test(w)) {
      if (loads(args[++i] ?? "")) return true;
    } else if (LOAD_GLUED.test(w)) {
      if (loads(w.replace(LOAD_GLUED, ""))) return true;
    } else if (test && (w === "-t" || w === "--test-name-pattern")) i++;
    else if (w.startsWith("-")) continue;
    else if (test) {
      // `bun test test/people.store` only filters the test files; a path to the module itself is a file to run.
      const module = MODULE_PATH_RE.exec(w);
      if (module && (module[1] || (/[\\/]/.test(w) && !isTestDir(w)))) return true;
      if (/[\\/]|\.[cm]?[jt]sx?$/.test(w) && !isTestDir(w) && expandsToModule(w, true)) return true;
    } else {
      if (expandsToModule(w, script)) return true;
      if (w !== "run" && w !== "x" && w !== "exec") script = false;
    }
  }
  return false;
}

const EXPORTS = new Set(["export", "declare", "typeset", "readonly", "local"]);
/** Variables that make a program load code of the line's choosing, whatever their value. */
const LOADER_VARS = /^(?:BUN_PRELOAD|BUN_CONFIG_PRELOAD|BUN_CONFIG_FILE|BASH_ENV|LD_PRELOAD|DYLD_\w+|NODE_PATH)$/;
/** NODE_OPTIONS and BUN_OPTIONS that load nothing. */
const SAFE_OPTION = /^(?:|\d+|--(?:max-old-space-size|stack-size|stack-trace-limit)(?:=\d+)?|--(?:no-warnings|no-deprecation|trace-warnings|trace-deprecation|enable-source-maps|smol|silent))$/;
/** A PATH entry that can't be a folder of this line's choosing beside the project: absolute, the home, the old PATH, node_modules/.bin. */
const SAFE_PATH = /^(?:\/|~|\$(?:HOME|PATH|\{HOME\}|\{PATH\})(?:\/|$)|(?:(?:\$PWD|\$\{PWD\}|\.)\/)?node_modules\/\.bin\/?$)/;

/** An assignment in front of a command, or exported, that changes which program or code the next command runs. */
function setsLoader({ argv, raw }: Call): boolean {
  const words = EXPORTS.has(argv[0] ?? "") ? raw : raw.slice(0, raw.length - argv.length);
  return words.some((w) => {
    const m = /^([A-Za-z_]\w*)\+?=([^]*)$/.exec(w);
    if (!m) return false;
    const [, name = "", value = ""] = m;
    if (name === "PATH") return !value.split(":").every((p) => SAFE_PATH.test(p));
    if (name === "NODE_OPTIONS" || name === "BUN_OPTIONS") return !value.split(/\s+/).every((o) => SAFE_OPTION.test(o));
    return LOADER_VARS.test(name);
  });
}
/** `PATH=. eval …`: eval's own words leave the parsed calls, the assignment with them. */
const ASSIGNED_EVAL_RE = /(?:^|[;&|(\n])[ \t]*(?:[A-Za-z_]\w*=[^\s;&|(]*[ \t]+)+eval(?![\w-])/;

const SHELL_RE = /^(?:sh|bash|zsh|dash|ksh|fish)$/;
const STDIN_RE = /^(?:-|\/dev\/(?:stdin|fd\/\d+)|\/proc\/[^/]+\/fd\/\d+)$|\$\(/;
/** Programs that write the file a later command of the line could run. */
const WRITERS = new Set(["tee", "cp", "mv", "ln", "install", "dd"]);

/** The script a shell call reads: a file, `-` for stdin; null for another program or `sh -c` (its script is parsed into calls). */
function shellScript(call: Call): string | null {
  const head = baseName(call.argv[0] ?? "");
  if (head === "." || head === "source") return call.argv[1] ?? null;
  if (!SHELL_RE.test(head)) return null;
  const args = call.raw.slice(call.raw.findIndex((w) => baseName(w) === head) + 1);
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (/^-[a-z]*c$/.test(w)) return null;
    if (/^-[a-z]*s$/.test(w)) return "-";
    if (/^(?:[-+][oO]|--rcfile|--init-file)$/.test(w)) i++;
    else if (w === "-" || !/^[-+]/.test(w)) return w;
  }
  return "-";
}

/** The files a call writes: its `>` targets, and every word of a WRITERS command. */
const writes = ({ argv, outs }: Call) => (WRITERS.has(baseName(argv[0] ?? "")) ? [...outs, ...argv.slice(1)] : outs);

/** A call whose program the shell fills in (`$B x`, an alias), or that runs the line's own text (`written`) or the module itself. */
function runsUnseen(call: Call, written: Set<string>): boolean {
  const program = call.argv[0] ?? "";
  if (program === "alias" || program === "hash") return call.argv.length > 1;
  if (baseName(program).includes("$") || /^\$\{[^}]*\//.test(program) ||program === "{}") return true;
  if (/[\\/]/.test(program) && namesCode(program)) return true;
  const file = shellScript(call) ?? program;
  return STDIN_RE.test(file) || written.has(file);
}

/** The whole line: it names a protected module and something in it may execute that. `text`: the command, its paths normalised. */
export function lineRunsSecret(command: string, text: string, calls: Call[], dialect: Dialect): boolean {
  const all = [text, ...calls.map((c) => c.raw.join("\n"))].join("\n"); // the words too: quotes and `\` removed
  if (!names(all)) return false;
  // Inline runtime code (`-e`, `-c`, a heredoc) that imports what reads the vault; not a test file's name beside `bunx tsc`.
  if (calls.some(runsCode) && !(dialect === "sh" && isPlainDevLine(command, calls))) return true;
  if (dialect !== "sh") return false;
  if (calls.some(setsLoader) || ASSIGNED_EVAL_RE.test(command)) return true;
  if (!namesCode(all)) return false;
  const written = new Set(calls.flatMap(writes));
  return calls.some((c) => runsUnseen(c, written));
}
