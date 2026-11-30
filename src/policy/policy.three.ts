import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { appDir } from "../app.paths.ts";
import { isSecretPath } from "./policy.eval.paths.ts";
import { baseName, type Call } from "./policy.shell.ts";

// What a call does that the owner may want to hear about: push/release, recursive folder delete, reading or writing a
// secret file; and, for the opt-in modes, changing this protection itself. Hook fast path: light imports only.

const plainArgs = (a: string[]) => a.filter((w) => !w.startsWith("-"));
const GIT_VALUE_OPTS = ["-C", "-c", "--git-dir", "--work-tree", "--namespace"];

/** The git subcommand after global options (`git -C dir push` → push). */
function gitSub(a: string[]): string {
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

/** `rm` with a recursive flag (PowerShell: `Remove-Item -Recurse`). */
export function deletesFolder({ argv: [head = "", ...args] }: Call): boolean {
  if (/^remove-item$/i.test(head)) return args.some((w) => /^-r(?:ecurse)?$/i.test(w));
  return baseName(head) === "rm" && args.some((w) => w === "--recursive" || /^-[a-zA-Z]*[rR]/.test(w));
}

/** Programs whose plain words are files they read or write. */
const FILE_PROGRAMS = new Set([
  "cat", "less", "more", "head", "tail", "bat", "nl", "tac", "strings", "xxd", "od", "hexdump", "base64", "cp", "mv", "scp", "rsync", "tee",
  "source", ".", "diff", "open", "vim", "vi", "nano", "sort", "cut", "Get-Content",
]);
/** Same, after a first word that is a pattern or a program, unless `-e`/`-f` gave it. */
const PATTERN_PROGRAMS = new Set(["grep", "egrep", "fgrep", "rg", "sed", "awk", "jq", "yq"]);

/** The files a call reads or writes, as it names them. */
function fileOperands({ argv: [head = "", ...args], ins, outs }: Call): string[] {
  const name = baseName(head);
  const words = plainArgs(args);
  let files: string[] = [];
  if (FILE_PROGRAMS.has(name)) files = words;
  else if (PATTERN_PROGRAMS.has(name)) files = args.some((w) => w === "-e" || w === "-f") ? words : words.slice(1);
  else if (name === "curl") files = args.flatMap((w, i) => [/(?:^|=)@(.+)$/.exec(w.replace(/^-[dF]/, ""))?.[1] ?? "", /^(?:-T|--upload-file)$/.test(args[i - 1] ?? "") ? w : ""]);
  return [...files, ...ins, ...outs].filter(Boolean);
}

/** Reads or writes a real secret file. */
export const touchesSecret = (call: Call): boolean => fileOperands(call).some(isSecretPath);

/** Under the state dir: the mode, the cells, what lifts them. Claude Code's own settings and everything else are free. */
const STATE = ["config.json", "policy.compiled.json", "host", "orders"];
/** True when `path` (absolute, `~`, `$HOME` or relative to `cwd`) is one of the files that hold the protection. */
export function isProtectionFile(path: string, cwd: string | undefined, home = process.env.HOME || homedir()): boolean {
  const p = path.replace(/^(?:~|\$HOME|\$\{HOME\})(?=$|\/)/, home);
  const rel = relative(appDir(), isAbsolute(p) ? resolve(p) : join(cwd ?? "/", p));
  return STATE.includes(rel.split(/[\\/]/)[0]!);
}

const READERS = new Set(["cat", "less", "more", "head", "tail", "bat", "ls", "stat", "wc", "file", "grep", "egrep", "rg", "jq", "diff", "du", "find", "cd", "echo", "printf", "git"]);
const FREE_POLICY = ["show", "audit"];
const HELP = ["-h", "--help"];
/** Operations of `app change` (and the app_change tool) that change the protection; every other one is free. */
export const PROTECTION_OPS: readonly unknown[] = ["policy.delegation", "preset.use", "preset.create", "preset.edit", "preset.delete", "preset.undo"];
const API_RE = /\/api\/(?:policy|grants|delegation|authority)\b/;
const API_WRITE_RE = /^(?:-X|--request|-d|--data|-T|-F|--json|--method|--post)/;

/** A `claude-manager` (or `bun src/cli.ts`) call that changes the protection; everything else the CLI does is free. */
function changesByCli(argv: string[], worker: boolean): boolean {
  const viaBun = baseName(argv[0] ?? "") === "bun" && /(?:^|\/)src\/cli\.ts$/.test(argv[1] ?? "");
  if (!viaBun && baseName(argv[0] ?? "") !== "claude-manager") return false;
  const [cmd, ...args] = argv.slice(viaBun ? 2 : 1);
  if (args.some((w) => HELP.includes(w))) return false;
  if (cmd === "protect") return plainArgs(args).length > 0;
  if (cmd === "policy") return !!args[0] && !FREE_POLICY.includes(args[0]);
  if (cmd === "preset") return PROTECTION_OPS.includes(`preset.${args[0]}`) && !args.includes("--dry-run");
  if (cmd === "app") return args[0] === "change" && PROTECTION_OPS.includes(args[1]!) && !args.includes("--dry-run");
  if (cmd === "uninstall") return !args.includes("--dry-run");
  return cmd === "grant" && worker && args[0] !== "list"; // a main session's grant is its job
}

/** A call that changes this protection: its CLI, its state files, the dashboard's policy API. */
export function changesProtection(call: Call, worker: boolean, cwd: string | undefined): boolean {
  const { argv, outs } = call;
  const name = baseName(argv[0] ?? "");
  if (changesByCli(argv, worker)) return true;
  if (outs.some((p) => isProtectionFile(p, cwd))) return true;
  if ((name === "curl" || name === "wget") && argv.some((w) => API_RE.test(w))) return argv.some((w) => API_WRITE_RE.test(w));
  if (name === "cp") return isProtectionFile(argv.at(-1)!, cwd);
  const reads = READERS.has(name) || (name === "sed" && !argv.some((w) => w.startsWith("-i")));
  return !reads && argv.slice(1).some((w) => isProtectionFile(w, cwd));
}
