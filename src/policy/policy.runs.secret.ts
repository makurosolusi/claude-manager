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
/** A longer shell pattern given to a runner, or a longer PATH, is not tried: it counts as a match. */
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
    if (!/[*?[{]/.test(base) || !(any || /[a-z]/.test(base.replace(/\.(?:\w{2,3}|\{\w{2,3}(?:,\w{2,3})*\})$/, "")))) return false;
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

/** Programs that run none of their words: `grep -rn bun src` searches for a runner's name. */
const READERS = new Set(["basename", "cat", "dirname", "echo", "egrep", "fgrep", "grep", "head", "ls", "lsof", "pgrep", "printf", "pwd", "rg", "tail", "type", "wc", "whereis", "which"]);
const GIT_READS = new Set(["add", "blame", "commit", "diff", "log", "show", "status"]);
/** The program only reads its words. Spares it the guesses of `callRunsSecret` (globs), never the named-module rule: `echo bun x | xargs env` runs. */
const onlyReads = ({ argv: [name = "", verb = ""] }: Call) => READERS.has(name) || (name === "git" && GIT_READS.has(verb));

/** The runner of a call, any word of it (`setsid bun x`), and the words after it; null without one. `test`: a test run (`bun test`, `npm run test`). */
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
  if (onlyReads(call)) return false;
  const loads = (file: string) => names(file) || expandsToModule(file, true) || fileNames(file, cwd);
  let script = !test; // the first plain word is the file that runs
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (LOAD_OPTION.test(w)) {
      if (loads(args[++i] ?? "")) return true;
    } else if (LOAD_GLUED.test(w)) {
      if (loads(w.replace(LOAD_GLUED, ""))) return true;
    } else if (test && (w === "-t" || w === "--test-name-pattern")) i++;
    else if (w === "--check") script = false; // `node --check x.ts` only parses
    else if (w.startsWith("-")) continue;
    else if (test) {
      // `bun test test/people.store` only filters the test files; a path to the module itself is a file to run.
      const module = MODULE_PATH_RE.exec(w);
      if (module && (module[1] || (/[\\/]/.test(w) && !isTestDir(w)))) return true;
      if (/[\\/]|\.[cm]?[jt]sx?$/.test(w) && !isTestDir(w) && expandsToModule(w, /^(?:[./~]|\$(?:PWD|HOME|\{PWD\}|\{HOME\}|\(\))\/)/.test(w))) return true; // `src/*` filters, `./src/*` is run
    } else {
      if (expandsToModule(w, script)) return true;
      if (w !== "run" && w !== "x" && w !== "exec") script = false;
    }
  }
  return false;
}

const EXPORTS = new Set(["export", "declare", "typeset", "readonly", "local"]);
/** Variables that make a program load code of the line's choosing, whatever their value. */
const LOADER_VARS = /^(?:BUN_PRELOAD|BUN_CONFIG_PRELOAD|BUN_CONFIG_FILE|BASH_ENV|LD_PRELOAD|DYLD_\w+|NODE_PATH|GIT_EXTERNAL_DIFF)$/;
/** A pager is a program; these only show text. */
const PAGER_VARS = /^(?:GIT_|MAN)?PAGER$/;
const SAFE_PAGER = /^(?:|cat|more|less(?: -\w+)*)$/;
/** NODE_OPTIONS and BUN_OPTIONS that load no file; one that is not listed may (`--import`, `--require`, `--env-file`, `--config`). */
const SAFE_OPTION = new RegExp(`^(?:|\\d+|--(?:${[
  "(?:max-old-space-size|max-semi-space-size|stack-size|stack-trace-limit)(?:=\\d+)?", "inspect(?:-brk|-wait)?(?:=[\\w.:]+)?", "(?:unhandled-rejections|dns-result-order)=[\\w-]+",
  "(?:no|trace)-[a-z-]+", "experimental-(?:vm-modules|strip-types|transform-types|require-module|detect-module|worker|websocket|sqlite)",
  "enable-source-maps", "expose-gc", "pending-deprecation", "throw-deprecation", "smol", "silent", "hot", "bun",
].join("|")}))$`);
/** A PATH entry that can't be a folder of this line's choosing beside the project: absolute, the old PATH, node_modules/.bin. */
const SAFE_PATH = /^(?:\/|\$(?:PATH|\{PATH\})(?:\/|$)|(?:(?:\$PWD|\$\{PWD\}|\$\(\)|\.)\/)?node_modules\/\.bin\/?$)/;
/** A PATH entry under a variable: `$HOME/x`, `${BUN_INSTALL}/bin`; the home may stand alone. */
const VAR_PATH = /^(?:\$([A-Za-z]\w*)|\$\{([A-Za-z]\w*)\})\/|^\$(HOME)$|^~()(?:\/|$)/;

/** Safe, or under a variable the line itself doesn't set (as a word of its own, or `${X:=…}`); $PWD follows `cd`. */
function safePathEntry(entry: string, command: string): boolean {
  if (SAFE_PATH.test(entry)) return true;
  const m = VAR_PATH.exec(entry);
  if (!m) return false;
  const name = m[1] ?? m[2] ?? "HOME";
  return !/^(?:PWD|OLDPWD|DIRSTACK)$/.test(name) && !new RegExp(`(?<![$\\w{])${name}(?!\\w)|\\{${name}:?=`).test(command);
}

/** An assignment in front of a command, or exported, that changes which program or code the next command runs. */
function setsLoader({ argv, raw }: Call, command: string): boolean {
  const words = EXPORTS.has(argv[0] ?? "") ? raw : raw.slice(0, raw.length - argv.length);
  return words.some((w) => {
    const m = /^([A-Za-z_]\w*)\+?=([^]*)$/.exec(w);
    if (!m) return false;
    const [, name = "", value = ""] = m;
    if (name === "PATH") return value.length > MAX_PATTERN || !value.split(":").every((p) => safePathEntry(p, command));
    if (name === "NODE_OPTIONS" || name === "BUN_OPTIONS") return !value.split(/\s+/).every((o) => SAFE_OPTION.test(o));
    return LOADER_VARS.test(name) || (PAGER_VARS.test(name) && !SAFE_PAGER.test(value));
  });
}
/** `PATH=. eval …`: eval's own words leave the parsed calls, the assignment with them. */
const ASSIGNED_EVAL_RE = /(?:^|[;&|(\n])[ \t]*(?:[A-Za-z_]\w*=[^\s;&|(]*[ \t]+)+eval(?![\w-])/;

const SHELL_RE = /^(?:sh|bash|zsh|dash|ksh|fish|csh|tcsh)$/;
/** Shells whose `-c` script the parser reads into calls (policy.shell.ts). */
const PARSED_SHELL_RE = /^(?:sh|bash|zsh|dash|ksh)$/;
const STDIN_RE = /^(?:-|\/dev\/(?:stdin|fd\/\d+)|\/proc\/[^/]+\/fd\/\d+)$|\$\(\)$/;
/** Programs that write the file a later command of the line could run. */
const WRITERS = new Set(["tee", "cp", "mv", "ln", "install", "dd"]);

/** The script a shell call reads: a file, `-` for stdin or text not parsed; null for another program or `sh -c` (its script is parsed into calls). */
function shellScript(call: Call): string | null {
  const box = /^(?:busy|toy)box$/.test(baseName(call.argv[0] ?? ""));
  const head = baseName(call.argv[box ? 1 : 0] ?? "");
  if (head === "." || head === "source") return call.argv[1] ?? null;
  if (!SHELL_RE.test(head)) return null;
  const args = call.raw.slice(call.raw.findIndex((w) => baseName(w) === head) + 1);
  if (args[0] === "--version" || args[0] === "--help") return null; // prints and ends, reads nothing
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (/^-[a-z]*c$/.test(w)) return !box && PARSED_SHELL_RE.test(head) ? null : "-";
    if (/^-[a-z]*s$/.test(w)) return "-";
    if (/^(?:[-+][oO]|--rcfile|--init-file)$/.test(w)) i++;
    else if (w === "-" || !/^[-+]/.test(w)) return w;
  }
  return "-";
}

/** A file's name without its folder: `run.sh`, `./run.sh` and `$PWD/run.sh` are one file, and a PATH folder finds a program by it. */
const lastPart = (file: string) => file.slice(file.lastIndexOf("/") + 1);
/** The names of the files a call writes: its `>` targets, and every word of a WRITERS command. */
const writes = ({ argv, outs }: Call) => (WRITERS.has(baseName(argv[0] ?? "")) ? [...outs, ...argv.slice(1)] : outs).map(lastPart);

/** A call whose program the shell fills in (`$B x`, an alias), or that runs the line's own text (`written`) or the module itself. */
function runsUnseen(call: Call, written: Set<string>): boolean {
  const program = call.argv[0] ?? "";
  if (program === "alias" || program === "hash" || program === "enable") return call.argv.length > 1;
  if (program === "") return call.raw.includes("xargs") && call.raw.length > 1; // `… | xargs env`: the program comes on stdin
  if (baseName(program).includes("$") || /^\$\{[^}]*\//.test(program) || program === "{}") return true;
  if (/[\\/]/.test(program) && namesCode(program)) return true;
  const file = shellScript(call) ?? program;
  return STDIN_RE.test(file.replace(/\/(?:\.?\/)+/g, "/")) || (file !== "" && written.has(lastPart(file)));
}

/**
 * The whole line: it names a protected module and something in it may execute that. `text`: the command, its paths normalised.
 * Invariant (policy.runs.secret.test.ts): a runner's name anywhere beside a module's is refused, whatever the program; the
 * one exception is `isPlainDevLine`. Every other check here only adds refusals.
 */
export function lineRunsSecret(command: string, text: string, calls: Call[], dialect: Dialect): boolean {
  const all = [text, ...calls.map((c) => c.raw.join("\n"))].join("\n"); // the words too: quotes and `\` removed
  if (!names(all)) return false;
  // Inline runtime code (`-e`, `-c`, a heredoc) that imports what reads the vault; not a test file's name beside `bunx tsc`.
  if (calls.some(runsCode) && !(dialect === "sh" && isPlainDevLine(command, calls))) return true;
  if (dialect !== "sh") return false;
  if (calls.some((c) => setsLoader(c, command)) || ASSIGNED_EVAL_RE.test(command)) return true;
  if (!namesCode(all)) return false;
  const written = new Set(calls.flatMap(writes));
  return calls.some((c) => runsUnseen(c, written));
}
