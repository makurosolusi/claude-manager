import { homedir } from "node:os";
import nodePath, { isAbsolute, join, relative, resolve } from "node:path";
import { appDir } from "../app.paths.ts";
import { isSecretPath } from "./policy.eval.paths.ts";
import { baseName, shellCalls, type Call } from "./policy.shell.ts";
import { readsVault } from "./policy.vault.ts";
import { sleepOverLimit } from "./policy.sleep.limits.ts";
import { normalisePaths } from "./policy.telegram.ts";

// What a call does that the owner may want to hear about: push/release, recursive folder delete, reading or writing a
// secret file; and, for the opt-in modes, changing this protection itself. Hook fast path: light imports only.

const plainArgs = (a: string[]) => a.filter((w) => !w.startsWith("-"));
const GIT_VALUE_OPTS = ["-C", "-c", "--git-dir", "--work-tree", "--namespace"];

/** The git subcommand after global options (`git -C dir push` → push). */
export function gitSub(a: string[]): string {
  for (let i = 0; i < a.length; i++) {
    if (GIT_VALUE_OPTS.includes(a[i]!)) i++;
    else if (!a[i]!.startsWith("-")) return a[i]!;
  }
  return "";
}

const PUBLISHES: Record<string, (a: string[]) => boolean> = {
  git: (a) => gitSub(a) === "push" && !a.includes("--dry-run"),
  gh: (a) => (a[0] === "release" && /^(?:create|edit|upload|delete)$/.test(a[1] ?? "")) || (a[0] === "pr" && a[1] === "merge"),
  docker: (a) => plainArgs(a)[0] === "push",
  fly: (a) => plainArgs(a)[0] === "deploy",
  vercel: (a) => a.includes("--prod") || ["deploy", "promote", "rollback"].includes(plainArgs(a)[0] ?? "") || a.length === 0,
};
PUBLISHES.flyctl = PUBLISHES.fly!;
for (const pm of ["npm", "bun", "pnpm", "yarn", "cargo"]) PUBLISHES[pm] = (a) => plainArgs(a)[0] === "publish" && !a.includes("--dry-run");

/** Pushes, publishes, releases, merges a PR or deploys. */
export function pushes({ argv: [head = "", ...args] }: Call): boolean {
  const name = baseName(head);
  return Object.hasOwn(PUBLISHES, name) && PUBLISHES[name]!(args);
}

/** PowerShell's `Remove-Item` and its aliases, and cmd's `rd`/`rmdir`/`del`/`erase`. */
const WIN_REMOVE = new Set(["remove-item", "ri", "del", "erase", "rd", "rmdir"]);

/** `rm` with a recursive flag; `Remove-Item -Recurse` (any prefix, any alias); cmd `rd /s`, `del /s`. */
export function deletesFolder({ argv: [head = "", ...args] }: Call): boolean {
  const name = baseName(head);
  if (WIN_REMOVE.has(name)) return args.some((w) => /^\/s$/i.test(w) || (/^-r/i.test(w) && "-recurse".startsWith(w.toLowerCase())));
  return name === "rm" && args.some((w) => w === "--recursive" || /^-[a-zA-Z]*[rR]/.test(w));
}

/** Programs whose plain words are files they read or write. */
const FILE_PROGRAMS = new Set([
  "cat", "less", "more", "head", "tail", "bat", "nl", "tac", "strings", "xxd", "od", "hexdump", "base64", "cp", "mv", "scp", "rsync", "tee",
  "source", ".", "diff", "open", "vim", "vi", "nano", "sort", "cut", "get-content", "gc", "type", "select-string", "sls", "copy-item", "cpi",
  "copy", "import-csv", "ipcsv", "findstr",
]);
/** PowerShell's `-Param:value`: the value. */
const paramValue = (w: string) => w.replace(/^-\w+:(?=.)/, "");
/** A .NET static call (`[IO.File]::ReadAllText`): its arguments are files. */
const STATIC_CALL_RE = /^\[[\w.]+\]::\w+$/;
/** Same, after a first word that is a pattern or a program, unless `-e`/`-f` gave it. */
const PATTERN_PROGRAMS = new Set(["grep", "egrep", "fgrep", "rg", "sed", "awk", "jq", "yq"]);

/** The files a call reads or writes, as it names them (redirects included). */
export function fileOperands({ argv: [head = "", ...args], ins, outs }: Call): string[] {
  const name = baseName(head);
  const words = plainArgs(args.map(paramValue));
  let files: string[] = [];
  if (FILE_PROGRAMS.has(name)) files = words;
  else if (STATIC_CALL_RE.test(head)) files = args.flatMap((w) => w.split(","));
  else if (PATTERN_PROGRAMS.has(name)) files = args.some((w) => w === "-e" || w === "-f") ? words : words.slice(1);
  else if (name === "curl") files = args.flatMap((w, i) => [/(?:^|=)@(.+)$/.exec(w.replace(/^-[dF]/, ""))?.[1] ?? "", /^(?:-T|--upload-file)$/.test(args[i - 1] ?? "") ? w : ""]);
  return [...files, ...ins, ...outs].filter(Boolean);
}

/** Reads or writes a real secret file. */
export const touchesSecret = (call: Call): boolean => fileOperands(call).some(isSecretPath) || readsVault(call);

/** Under the state dir: the mode, the cells, what lifts them. Claude Code's own settings and everything but BRAIN_STORE_RE are free. */
const STATE = ["config.json", "policy.compiled.json", "host", "orders", "sleep", "nodes", "telegram", "toolbox"]; // sleep: the window's reports and counters; nodes: role.json (the unattended flag) and the reports db; telegram: the paired owner; toolbox: shared tools and their permits
/**
 * The owner's answers kept under `browser/`: which sites may use the camera and microphone (with its lock and temp file), the session files
 * (a held action's yes), and the folder itself (moved or replaced whole); the rest of `browser/` is free.
 */
const BROWSER_ANSWERS_RE = /^browser(?:[\\/](?:permissions\.json(?:\.[^\\/]*)?|sessions(?:[\\/].*)?))?$/i;
/** What the owner's rules rest on: the notes for every project, the scan of his messages, and his messages themselves; with their temp and WAL files. */
const BRAIN_STORE_RE = /^(?:brain[\\/]_(?:global|learn)\.json|tasks[\\/]tasks\.db)(?:[.-][^\\/]*)?$/i;
const BRAIN_STORES = ["brain/_global.json", "brain/_learn.json", "tasks/tasks.db"];
/** How a command names the home folder: `~`, `$HOME`, cmd's `%USERPROFILE%`, PowerShell's `$env:USERPROFILE`. */
const HOME_RE = /^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|%HOMEDRIVE%%HOMEPATH%|\$\{?env:(?:USERPROFILE|HOME)\}?)(?=$|[\\/])/i;

/** A path as Windows opens it: `\\?\C:\`, `\\host\c$\` and Git Bash's `/c/` are `C:\`; `:stream` and trailing dots or spaces dropped. */
function windowsSpelling(path: string): string {
  const drive = path.replace(/^[\\/]{2}[?.][\\/](?=[a-z]:)/i, "").replace(/^[\\/]{2}[^\\/]+[\\/]([a-z])\$(?=[\\/]|$)/i, "$1:").replace(/^\/([a-z])(?=\/|$)/i, "$1:");
  return drive.split(/[\\/]/).map((s, n) => (n === 0 && /^[a-z]:$/i.test(s) ? s : s.replace(/:.*$/, "").replace(/(?<=[^.])[. ]+$/, ""))).join("\\");
}

/**
 * `path` (absolute, home-relative or relative to `cwd`) as a path under the state folder `dir`; null when it can't be resolved but may
 * be in there: an 8.3 short name under home (`CLAUDE~1`), or a path through a variable that names the state folder.
 * `p` is the platform's path module (win32: `\`, `C:`).
 */
export function underState(path: string, cwd: string | undefined, home = process.env.HOME || homedir(), p: typeof nodePath = nodePath, dir = appDir()): string | null {
  const raw = paramValue(path).replace(HOME_RE, home);
  // macOS reaches every user file under `/System/Volumes/Data` too.
  const abs = p.sep === "\\" ? windowsSpelling(raw) : raw.split("/").map((s) => s.replace(/(?<=[^.])[. ]+$/, "")).join("/").replace(/^\/+System\/+Volumes\/+Data(?=\/)/i, "");
  const segments = abs.split(/[\\/]/).map((s) => s.toLowerCase());
  if (/[$%]/.test(abs) && segments.includes(p.basename(dir).toLowerCase())) return null; // `$env:X\..\.claude-manager`: unresolved, but it names the folder
  const full = p.isAbsolute(abs) ? p.resolve(abs) : p.join(cwd ?? p.sep, abs);
  const fromHome = p.relative(home, full);
  if (p.sep === "\\" && !fromHome.startsWith("..") && !p.isAbsolute(fromHome) && fromHome.split(/[\\/]/).some((s) => /~\d/.test(s))) return null;
  return p.relative(dir, full);
}

/**
 * True when `path` is one of the files that hold the protection or the owner's rules, or the state folder itself. Names compare
 * without case (Windows and macOS disks ignore it), Windows spellings of the same file count, and so does a path `underState` can't resolve.
 */
export function isProtectionFile(...where: Parameters<typeof underState>): boolean {
  const rel = underState(...where);
  return rel === null || rel === "" || STATE.includes(rel.split(/[\\/]/)[0]!.toLowerCase()) || BROWSER_ANSWERS_RE.test(rel) || BRAIN_STORE_RE.test(rel);
}

/** True when `path` is, or as a glob can match, a file the owner's rules rest on (BRAIN_STORES). */
export function isBrainStore(...where: Parameters<typeof underState>): boolean {
  const rel = underState(...where);
  if (rel === null) return BRAIN_STORES.some((f) => where[0].toLowerCase().includes(nodePath.basename(f)));
  if (BRAIN_STORE_RE.test(rel)) return true;
  if (!/[*?[{]/.test(rel)) return false;
  const glob = new Bun.Glob(rel);
  return BRAIN_STORES.some((f) => glob.match(f));
}

const READERS = new Set(["cat", "less", "more", "head", "tail", "bat", "ls", "stat", "wc", "file", "grep", "egrep", "rg", "jq", "diff", "du", "find", "cd", "echo", "printf", "git"]);
const FREE_POLICY = ["show", "audit"];
const HELP = ["-h", "--help"];
/** Operations of `app change` (and the app_change tool) that change the protection; every other one is free. */
export const PROTECTION_OPS: readonly unknown[] = ["policy.delegation", "preset.use", "preset.create", "preset.edit", "preset.delete", "preset.undo"];
/**
 * The dashboard's API, on any host: a write to it passes as the owner's click. Every write route is listed (owner.call.test.ts).
 * Limits: an address built at run time, or a program that isn't listed, is not seen.
 */
const API_RE = /\/api\/(?:agent-file|agents|approvals|authority|autopilot|brain|browser|budget|central|claude|config|dashboard|delegation|desktop|devices|divisions|files|market|grants|habits|ideas|jobs|machine|managers|messages|needs|nodes|notes|peers|people-chat|policy|privacy|projects|quick|recordings|reminders|remotes|service|sessions|since|smart|sounds|speech|statusline|storage|tasks|tiers|tools|update|voice|whatsnew|workspace)(?![\w-])/;
const CURL_WRITE_RE = /^(?:-[a-zA-Z#]*[XdTFK]|--(?:request|data|upload-file|form|json|method|post|body|config))/;
const HTTP_PROGRAM_RE = /^(?:https?|xh|xhs|bun|deno|node|python[\d.]*|ruby|perl|php|iwr|irm|invoke-(?:webrequest|restmethod))$/i;
const METHOD_RE = /\b(?:post|put|patch|delete)/i;

/** `%xx` of a letter, digit, `-._~` or `%` itself; other bytes would split a path segment when decoded. */
const PLAIN_ESCAPE_RE = /%(2[5de]|3\d|[46][1-9a-f]|[57][0-9a]|5f|7e)/gi;
const unescapePlain = (text: string) => text.replace(PLAIN_ESCAPE_RE, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/**
 * True when `word` names an address `re` knows, as written or as a client and server shorten it: `..`, `.`, `//`, percent-encoding
 * (twice over). Only adds matches. No case folding: the dashboard's router compares paths with case.
 */
export const namesAddress = (re: RegExp, word: string): boolean => re.test(word) || (/[\\/%]/.test(word) && re.test(normalisePaths(unescapePlain(unescapePlain(word)))));

/** A write to the dashboard's HTTP API. */
export function callsApi(name: string, argv: string[]): boolean {
  const web = name === "curl" || name === "wget";
  if (!(web || HTTP_PROGRAM_RE.test(name)) || !argv.some((w) => namesAddress(API_RE, w))) return false;
  if (web) return argv.some((w) => CURL_WRITE_RE.test(w));
  // An address or code, not a file path (`bun test src/api/agents/patch.test.ts`); httpie posts when given `key=value`.
  return argv.some((w) => /[:('"`]/.test(w) && namesAddress(API_RE, w)) && (argv.some((w) => METHOD_RE.test(w)) || (/^h|^x/.test(name) && argv.some((w) => /^[\w-]+:?=/.test(w))));
}
/**
 * The host's socket, which takes the owner's answers and messages; named as a path, inside a longer word, or from its folder.
 * On Windows it is the pipe `\\.\pipe\claude-manager-<12 hex>` (host.paths.ts), named in full, by its pipe folder, or by
 * its bare name as .NET's NamedPipeClientStream takes it.
 */
const SOCKET_RE = /host[\\/]host\.sock\b|(?:^|[:=])host\.sock$|claude-manager-[0-9a-f]{12}\b|pipe[\\/]+claude-manager-/i;

/** The CLI's name as a command word: `claude-manager`, its 8.3 name `CLAUDE~1`, or spelled around cmd's `%x%` (which may be empty). */
const isCliName = (word: string) => /^claude(?:-manager|~\d+)$/.test(baseName(word.replace(/%[^%]*%/g, "").replace(/@[\w.^~-]+$/, "")) /* `claude-manager@latest` */);
/** Programs that bind a name, alias, variable or new process to a word; given the CLI's name, the next step is unreadable. */
const BINDERS = new Set(["set-alias", "sal", "new-alias", "nal", "alias", "set", "setx", "set-variable", "sv", "new-variable", "nv", "start-process", "saps"]);
/** Programs that move, rename or link a folder: given the state folder or a parent of it, the protection moves away. */
export const MOVERS = new Set(["mv", "move", "move-item", "mi", "ren", "rename", "rename-item", "rni", "mklink", "new-item", "ni", "ln", "junction"]);

/** A `claude-manager` (or `bun src/cli.ts`) call that changes the protection; everything else the CLI does is free. */
/** The words after the CLI's name (`bun src/cli.ts`, `bun run dist/cli.js`, `node …/cli.js` and `bun run claude-manager` too: the script is the CLI), or null when the call is not the CLI. */
export function cliWords(argv: string[]): string[] | null {
  const script = isCliRuntime(argv[0] ?? "") ? argv.findIndex((w, i) => i > 0 && (CLI_FILE_RE.test(w) || (argv[1] === "run" && i === 2 && isCliName(w)))) : -1;
  return script < 0 && !isCliName(argv[0] ?? "") ? null : argv.slice(script < 0 ? 1 : script + 1);
}
const CLI_FILE_RE = /(?:^|[\\/])cli\.(?:ts|js|mjs)$/i;
const isCliRuntime = (word: string) => ["bun", "node"].includes(baseName(word));

/** `cliWords` of every tail of `argv` that is a CLI call (`ssh box claude-manager …`), in one pass: trying each tail costs its length again. */
export function cliTails(argv: string[]): string[][] {
  const out: string[][] = [];
  let runtime = false; // a `bun` or `node` before this word still waits for its script
  argv.forEach((w, i) => {
    if (isCliName(w) || (runtime && CLI_FILE_RE.test(w))) out.push(argv.slice(i + 1));
    if (CLI_FILE_RE.test(w)) runtime = false;
    else if (isCliRuntime(w) && !(argv[i + 1] === "run" && isCliName(argv[i + 2] ?? ""))) runtime = true;
  });
  return out;
}

function changesByCli(argv: string[], worker: boolean): boolean {
  const words = cliWords(argv);
  if (!words) return false;
  const [cmd, ...args] = words;
  if (args.some((w) => HELP.includes(w))) return false;
  if (cmd === "protect") return plainArgs(args).length > 0;
  if (cmd === "policy") return !!args[0] && !FREE_POLICY.includes(args[0]);
  if (cmd === "preset") return PROTECTION_OPS.includes(`preset.${args[0]}`) && !args.includes("--dry-run");
  if (cmd === "app") return args[0] === "change" && PROTECTION_OPS.includes(args[1]!) && !args.includes("--dry-run");
  if (cmd === "devices") return args[0] === "pair";
  // publish/token upload as the owner or set the key that does; hire/update --accept-code is the owner's yes to code that runs on this machine
  if (cmd === "market") return ((args[0] === "publish" || args[0] === "token") && !args.includes("--dry-run")) || ((args[0] === "hire" || args[0] === "update") && args.includes("--accept-code"));
  // A main manager may toggle sleep (managers scope, `assertAgentSleep`); `--all` is the owner's, and a worker is denied at every level (policy.sleep.worker.ts). Env can be cleared, so the hook asks too.
  // Over the manager limits (--all, no end, > 24 h) is asked for whoever runs it, env cleared or not.
  if (cmd === "sleep") return ((args[0] === "on" || args[0] === "off") && worker) || (args[0] === "on" && sleepOverLimit(args.slice(1)));
  if (cmd === "nodes") return args[0] === "attended";
  // `mcp serve --manager <id>` names which manager the server speaks for (peer chat sends as it): only the host starts it, never a manager's shell
  if (cmd === "mcp") return args[0] === "serve";
  if (cmd === "peers") return (args[0] === "read" && args.includes("--all")) || ["name", "invite", "join", "block", "unblock", "unlink", "post", "hide", "accept", "allow", "cancel", "review", "forward", "message", "redirect", "reject", "messages", "audit", "mute"].includes(args[0] ?? ""); // linking devices and deciding on friends' messages is the owner's (a manager must not approve its own incoming messages); the command refuses an agent too
  if (cmd === "uninstall") return !args.includes("--dry-run");
  if (cmd === "secret") return args[0] === "set" || args[0] === "rm"; // owner-only; env can be cleared, so the hook asks too
  if (cmd === "lessons") return worker && (args[0] === "add" || args[0] === "rm"); // a worker must not pin a lesson into every later worker; the manager records owner complaints
  if (cmd === "tasks") return worker && args[0] === "close"; // closing board tasks is the manager's audited call, never its worker's
  if (cmd === "rethink") return worker && args[0] !== "list"; // the second look is the manager's: a worker must not open its own way again
  return cmd === "grant" && worker && args[0] !== "list"; // a main session's grant is its job
}

/** True when `word` names the state folder or a folder that contains it (home, a drive root). */
function holdsState(word: string, cwd: string | undefined, home = process.env.HOME || homedir()): boolean {
  if (!/[\\/~]|^\.\.?$/.test(word)) return false; // a bare new name (`ren x cm-old`)
  const abs = paramValue(word).replace(HOME_RE, home);
  const rel = relative(isAbsolute(abs) ? resolve(abs) : join(cwd ?? "/", abs), appDir());
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/** `Set-Alias cm claude-manager`, `set x=claude-manager`, `$c='claude-manager'`: the call that follows can't be read. */
const bindsCli = ({ argv }: Call): boolean =>
  (BINDERS.has(baseName(argv[0] ?? "")) || /^\$[\w:]+=/.test(argv[0] ?? "")) && argv.some((w) => isCliName(w.replace(/^\$?[\w:]+=/, "")));

/** `managers approve|deny` and its twin `app change managers.approve|deny`: a manager's answer to its worker's prompt. */
const ANSWER_OPS = ["managers.approve", "managers.deny"];
/** Package managers that start a program by name (`npx x`, `bun x x`, `bun x`, `pnpm dlx|exec x`, `npm exec x`, `yarn dlx|exec x`). */
export const RUNNERS = new Set(["npx", "bunx", "pnpx", "bun", "pnpm", "npm", "yarn"]);
/** `desktop yes`, also with options before the verb (`desktop --why "…" yes`); a "yes" after another verb is only text (`desktop type yes`). */
const answersDesktop = (words: string[]): boolean =>
  words[0] === "desktop" && words.some((w, i) => w === "yes" && words.slice(1, i).every((v, j) => v.startsWith("-") || words[j]!.startsWith("-")));
/** `managers approve|deny` (or `app change managers.approve|deny`) or `desktop yes` as the CLI's own arguments (`cliWords`), else false. */
function answersCli(words: string[] | null): boolean {
  return !!words && (answersDesktop(words) || (words[0] === "managers" && ["approve", "deny"].includes(words[1] ?? "")) || (words[0] === "app" && words[1] === "change" && ANSWER_OPS.includes(words[2] ?? "")));
}
/**
 * A call a worker must not make: it would answer a permission prompt as its manager, who shares its env. The CLI call itself,
 * also started through a package manager (npx, bunx, bun, pnpm, npm, yarn, with any options and `-c`/`--call` strings), and the host's socket; with protection
 * off also a call that binds the CLI to a name (with protection on that call already asks). Checked for subagents only.
 * Best-effort, not a sandbox (the hook also reads the shell scripts a call runs, `fileScripts`): code in another language, a program that builds the CLI's name or the socket path at run time, and unreadable
 * code are not seen (protection asks about those). The host's own checks (owner, manager, worker origin) still hold.
 */
export function answersApproval(call: Call, guard = true): boolean {
  if (!guard && bindsCli(call)) return true;
  const { argv } = call;
  if (answersCli(cliWords(argv))) return true;
  // `shellCalls` drops some launchers (npx, bunx) from `argv`, so the runner is looked for in the raw words. Option words and
  // their values are skipped by trying every later position, not by knowing each runner's flags; a word with spaces
  // (`npx -c "claude-manager managers approve x"`) is read as a command line of its own.
  const at = call.raw.findIndex((w) => RUNNERS.has(baseName(w)));
  const tail = at < 0 ? [] : call.raw.slice(at + 1);
  if (cliTails(tail).some(answersCli)) return true;
  if (tail.some((w) => /\s/.test(w) && shellCalls(w).some((c) => answersApproval(c, guard)))) return true;
  const name = baseName(argv[0] ?? "");
  return !(READERS.has(name) || name === "sed") && argv.slice(1).some((w) => SOCKET_RE.test(w));
}

/**
 * True when a `sed` call only reads: no in-place option in any spelling (`-i`, `-Ei`, `-I`, `--in-place`), no script file,
 * and no `w`/`e` command. Any other `w` or `e` left in a script outside patterns and replacements counts as one.
 */
export function sedReads(args: string[]): boolean {
  if (args.some((w) => /^-[a-zA-Z]*[iIf]|^--(?:i|fi)/.test(w))) return false;
  const given = args.flatMap((w, i) => {
    const e = /^(?:-[a-zA-Z]*?e|--expression=?)(.*)$/.exec(w);
    return e ? [e[1] || (args[i + 1] ?? "")] : [];
  });
  const scripts = given.length ? given : [args.find((w) => !w.startsWith("-")) ?? ""];
  return scripts.every((script) => {
    let writes = false;
    const rest = script
      .replace(/(?<![a-zA-Z\\])[sy]([^\w\s\\])(?:\\.|(?!\1)[^\\])*\1(?:\\.|(?!\1)[^\\])*\1([a-zA-Z0-9]*)/g, (_, __, flags: string) => {
        writes ||= /[we]/.test(flags);
        return "";
      })
      .replace(/\/(?:\\.|[^\\/])*\/I?/g, "");
    return !writes && !/[weW]/.test(rest);
  });
}

const readsOnly = (argv: string[]): boolean => {
  const name = baseName(argv[0] ?? "");
  return READERS.has(name) || (name === "sed" && sedReads(argv.slice(1)));
};

/** A call that writes, moves or removes a file `is` knows, as far as its words tell: a redirect, `cp`'s target, or any word of a program that is no reader. */
export const writesFile = ({ argv, outs }: Call, is: (path: string) => boolean): boolean =>
  outs.some(is) || (baseName(argv[0] ?? "") === "cp" ? is(argv.at(-1)!) : !readsOnly(argv) && argv.slice(1).some(is));

/** A call that changes this protection: its CLI, its state files, the dashboard's policy API; or code it can't read. */
export function changesProtection(call: Call, worker: boolean, cwd: string | undefined): boolean {
  const { argv } = call;
  if (call.opaque) return true; // `powershell -EncodedCommand …` may do anything: ask
  const name = baseName(argv[0] ?? "");
  if (changesByCli(argv, worker)) return true;
  if (writesFile(call, (p) => isProtectionFile(p, cwd))) return true;
  if (callsApi(name, argv)) return true;
  if (bindsCli(call)) return true;
  if (MOVERS.has(name) && argv.slice(1).some((w) => holdsState(w, cwd))) return true;
  return name !== "cp" && !readsOnly(argv) && argv.slice(1).some((w) => SOCKET_RE.test(w));
}
