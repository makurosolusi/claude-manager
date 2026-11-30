import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { realPathCached } from "./policy.bash.claudecfg.ts";
import { cliCalls, OPAQUE_CALL } from "./policy.bash.launch.ts";

// The CLI run from source. A JS/TS runner near a claude-manager checkout is `control` when its target is, or can't be
// shown not to be, that checkout's `src/cli.ts`. Hook fast path: no file check unless a runner or `cli` is in the text.
// ponytail: reads the command, not the programs it runs. A script that imports or spawns the CLI, a shell alias or
// function, and a file prepared by an earlier command are not seen; only an OS sandbox closes those.

const HINT_RE = /\$|cli|bun|node|deno|np[mx]|yarn|tsx|ts-node|pnp|jiti|esno|vite/i;
/** Runners whose entry may sit behind flags or subcommands of their own: any argument may be the target. */
const ANY_ARG = ["bunx", "npx", "pnpx", "tsx", "ts-node", "ts-node-esm", "esno", "jiti", "vite-node", "swc-node"];
const RUNNERS = [...ANY_ARG, "bun", "node", "nodejs", "deno", "npm", "pnpm", "yarn"];
const baseName = (w: string) => w.slice(w.lastIndexOf("/") + 1).toLowerCase().replace(/(?:@[\w.^~-]*|\.exe)$/, "");
/** The runner, or a command word held in a variable (`$B src/cli.ts`). */
const RUNNER_WORD = { test: (w: string) => RUNNERS.includes(baseName(w)) || /^\$\{?\w+\}?$/.test(w) };
const CLI_BASE_RE = /^cli(?:\.[cm]?[jt]sx?)?$/i;
/**
 * A relative `src/cli` after a `cd` counts wherever the `cd` goes: the same command may have put a checkout there
 * (`cp -R`, `git clone`, `ln -s`), which a file check before it runs can't see.
 */
const CD_RE = /(?:^|[\s;&|(`])cd\s/i;
const SRC_CLI_RE = /^(?!\/)(?:.*\/)?src\/cli(?:\.[jt]s)?$/i;
const GLOB_RE =/[*?[\]{}]/;
const UNKNOWN_RE = /\$|^~[^/]|\{\}/;
const WORD_SPLIT_RE = /[\s;&|()<>`=,:]+/;
/** Directory changes: `cd`/`pushd`, and the `-C`, `--cwd`, `--dir`, `--prefix`, `--chdir` options of env, bun, pnpm, npm. */
const DIR_RE = /(?:(?:^|[\s;&|(`])(?:cd|pushd)[^\S\n]+|\s-C[\s=]*|\s--(?:cwd|dir|prefix|chdir)[\s=]+)([^\s;&|()`<>]*)/g;
const MAX_DIRS = 16;
const MAX_PATH_WORDS = 64;
const MAX_SCRIPT_DEPTH = 3;
/** Words read (and file reads, weighted) per command; past it, anything near a checkout counts: a slow hook would time out and fail open. */
const MAX_WORK = 20_000;
const SCRIPT_WORK = 500;
const VERSION_FLAGS = ["-v", "--version", "-h", "--help", "--revision"];
const EVAL_FLAGS = ["-e", "-p", "-pe", "--eval", "--print"];
/** Tools that read source files and never run them. */
const READERS = ["tsc", "prettier", "eslint", "biome", "oxlint"];
/** Subcommands that never run the entry given to them. */
const SAFE_SUBS: Record<string, string[]> = {
  bun: ["test", "install", "i", "add", "a", "remove", "rm", "update", "outdated", "link", "unlink", "pm", "audit", "publish", "create", "c", "upgrade", "init", "why", "info", "patch", "ci", "help"],
  deno: ["test", "fmt", "lint", "check", "doc", "install", "add", "info", "upgrade", "help"],
};
const NPM_SCRIPTS = ["start", "test", "t", "tst", "stop", "restart"];
/** Words that pass on to the target (`bun run x`, `deno task x`, `node inspect x`). */
const PASS_ON = ["run", "run-script", "rum", "urn", "task", "serve", "inspect", "watch"];
const PACKAGE_SUBS = ["x", "exec", "dlx", "node"];

const isCheckoutSrc = (dir: string) => existsSync(join(dir, "policy", "policy.compile.ts"));
const home = (p: string) => (/^~(?=\/|$)/.test(p) && process.env.HOME ? `${process.env.HOME}${p.slice(1)}` : p.replace(/^file:\/\//, ""));

/** True when `text` (unquoted, original case) runs a checkout's CLI entry with anything but a read-only call. `named`: the text before commit messages were stripped. */
export function runsSourceCli(text: string, named: string, cwd: string | undefined, isReadOnly: (args: string) => boolean, depth = 0, budget = { used: 0 }): boolean {
  if (!HINT_RE.test(named)) return false;
  const dirs = new Set([cwd ?? process.cwd()]);
  const moved = CD_RE.test(text);
  let lost = false; // a directory change that can't be followed
  for (const [, t = ""] of text.matchAll(DIR_RE)) {
    const to = home(t);
    if (!to || /^[-~]/.test(to) || GLOB_RE.test(to) || to.includes("$") || dirs.size >= MAX_DIRS) lost = true;
    else for (const d of [...dirs]) dirs.add(resolve(d, to));
  }
  if (/\bcdpath\b/i.test(text)) lost = true;

  /** The checkout that holds `dir`, or null; one stat per level, once per directory. */
  const roots = new Map<string, string | null>();
  const rootOf = (dir: string): string | null => {
    let root = roots.get(dir);
    if (root === undefined) {
      root = isCheckoutSrc(join(dir, "src")) ? dir : dirname(dir) === dir ? null : rootOf(dirname(dir));
      roots.set(dir, root);
    }
    return root;
  };
  const spent = (n: number) => (budget.used += n) > MAX_WORK;
  const words = named.split(WORD_SPLIT_RE).filter(Boolean);
  let near: boolean | undefined;
  /** True when the working directory, a `cd` target or a path argument is inside a checkout. */
  const nearCheckout = (): boolean =>
    (near ??= [...dirs].some((d) => rootOf(d) !== null) || pathWords().length > MAX_PATH_WORDS || pathWords().some((w) => [...dirs].some((d) => rootOf(resolve(d, home(w))) !== null)));
  const pathWords = () => [...new Set(words.filter((w) => w.includes("/") && !UNKNOWN_RE.test(w)))];
  const srcDirs = new Map<string, boolean>();
  const inSrc = (dir: string) => srcDirs.get(dir) ?? srcDirs.set(dir, [...dirs].some((d) => isCheckoutSrc(resolve(d, home(dir))))).get(dir)!;

  /** True when `w` is, or may expand to, the entry. */
  const isEntry = (w: string): boolean => {
    const cut = w.lastIndexOf("/") + 1;
    const [dir, base] = [w.slice(0, cut) || ".", w.slice(cut)];
    const unsure = (s: string) => GLOB_RE.test(s) || UNKNOWN_RE.test(s);
    if (!unsure(base) && !CLI_BASE_RE.test(base)) return false;
    if (moved && SRC_CLI_RE.test(w)) return true;
    if (lost && !w.startsWith("/") && CLI_BASE_RE.test(base)) return true;
    return unsure(dir) || UNKNOWN_RE.test(base) ? nearCheckout() : inSrc(dir);
  };
  let entryNamed: boolean | undefined;
  const namesEntry = () => (entryNamed ??= words.some(isEntry));
  const runs = (args: string[]) => !isReadOnly(args.join(" ").toLowerCase());

  /** The entry among a package runner's arguments (`npx tsx src/cli.ts`); with none, it may read a program from stdin. */
  const anyArg = (ws: string[]): boolean => {
    if (spent(ws.length)) return nearCheckout();
    const at = ws.findIndex((w) => !w.startsWith("-"));
    const tool = baseName(ws[at] ?? "");
    if (READERS.includes(tool) && ws.slice(0, at).every((w) => w === "--bun" || w === "-y" || w === "--yes")) return false;
    if (RUNNERS.includes(tool) && !ANY_ARG.includes(tool) && runnerCounts(tool, ws.slice(at + 1))) return true;
    const hit = ws.findIndex(isEntry);
    if (hit >= 0) return runs(ws.slice(hit + 1));
    return !ws.some((w, i) => i > at && w !== "-" && !w.startsWith("-")) && !ws.some((w) => VERSION_FLAGS.includes(w)) && namesEntry();
  };
  /** A package.json script, expanded with its arguments and read as a command in that checkout. */
  const scriptCounts = (name: string, rest: string[]): boolean =>
    [...new Set([...dirs].map(rootOf))].some((root) => {
      if (root === null) return false;
      if (spent(SCRIPT_WORK)) return true;
      let scripts: Record<string, string> = {};
      try {
        scripts = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
      } catch (err) {
        return (err as NodeJS.ErrnoException).code !== "ENOENT"; // an unreadable manifest proves nothing
      }
      if (!Object.hasOwn(scripts, name)) return false;
      if (depth >= MAX_SCRIPT_DEPTH) return true;
      const args = rest[0] === "--" ? rest.slice(1) : rest;
      const body = `${scripts[`pre${name}`] ?? ""};${scripts[name]} ${args.join(" ")};${scripts[`post${name}`] ?? ""}`.replace(/[\\'"]/g, "");
      return runsSourceCli(body, body, root, isReadOnly, depth + 1, budget);
    });
  /** A file or script name at the target position. */
  const targetCounts = (w: string, rest: string[]): boolean => {
    if (isEntry(w)) return runs(rest);
    if (w === "-" || /^\/(?:dev|proc)\//.test(w)) return namesEntry();
    if (w.includes("/node_modules/") || w.startsWith("node_modules/")) return anyArg([w, ...rest]);
    if (!w.includes("/") && scriptCounts(w, rest)) return true;
    if (!/[/.]/.test(w) || GLOB_RE.test(w) || UNKNOWN_RE.test(w)) return false;
    const files = [...dirs].map((d) => resolve(d, home(w)));
    const found = files.filter((f) => existsSync(f));
    // A link to the entry; a missing file beside it (`src/@(cli).ts`) or one this command may make from it (`cp`, `ln`).
    if (found.some((f) => { const real = realPathCached(f); return real !== f && isEntry(real); })) return runs(rest);
    return found.length === 0 && (files.some((f) => isCheckoutSrc(dirname(f))) || namesEntry());
  };
  const subCounts = (runner: string, w: string, rest: string[]): boolean => {
    if (runner === "npm") {
      if (NPM_SCRIPTS.includes(w)) return scriptCounts(/^ts?t?$/.test(w) ? "test" : w, rest);
      return PASS_ON.includes(w) ? runnerCounts("run", rest) : PACKAGE_SUBS.includes(w) && anyArg(rest);
    }
    if (runner !== "run") {
      if (SAFE_SUBS[runner]?.includes(w)) return false;
      if (runner === "bun" && w === "exec") return runsSourceCli(rest.join(" "), named, [...dirs][0], isReadOnly, depth + 1, budget);
      if (w === "build" || w === "compile" || w === "bundle") return rest.some(isEntry) || targetCounts(w, rest);
      if (w === "eval" && runner === "deno") return namesEntry();
      if (PASS_ON.includes(w)) return runnerCounts("run", rest);
      if (PACKAGE_SUBS.includes(w) && runner !== "node") return anyArg(rest);
    }
    return targetCounts(w, rest) || ((runner === "pnpm" || runner === "yarn") && rest.some(isEntry) && anyArg([w, ...rest]));
  };
  /** A word after a flag may be its value, so it is read as the target and the next word is read too. */
  const runnerCounts = (runner: string, ws: string[]): boolean => {
    if (ANY_ARG.includes(runner) || runner.startsWith("$")) return anyArg(ws);
    if (VERSION_FLAGS.includes(ws[0] ?? "")) return false;
    for (let i = 0; i < ws.length; i++) {
      if (spent(ws.length - i)) return nearCheckout();
      const w = ws[i]!;
      if (w.startsWith("-") && w !== "-") {
        if (EVAL_FLAGS.includes(w.replace(/=.*/s, "")) && runner !== "npm") return namesEntry();
        continue;
      }
      if (subCounts(runner, w, ws.slice(i + 1))) return true;
      if (!/^-[^=]*[^=-][^=]*$/.test(ws[i - 1] ?? "")) return false;
    }
    return namesEntry(); // no sure target: the program may come from stdin
  };

  for (const seg of text.split(/[;&|()<>`]/)) {
    const lines = seg.split("\n");
    const last = lines.findLastIndex((l) => l.split(/\s+/).some(RUNNER_WORD.test));
    for (let i = 0; i <= last; i++) {
      if (budget.used > MAX_WORK) break;
      const all = lines.slice(i).join(" ").split(/\s+/).filter(Boolean); // a `\`-continued line runs on
      const execs = all.flatMap((w, j) => (/^-(?:exec|ok)(?:dir)?$/.test(w) ? [j + 1] : [])); // find
      for (const from of [0, ...execs]) {
        const ws = all.slice(from);
        if (spent(ws.length)) break;
        for (const call of cliCalls(ws.join(" ").toLowerCase(), RUNNER_WORD, false, false)) {
          if (call === OPAQUE_CALL) { // xargs: stdin adds words, so only a target that is already named is known
            const at = ws.findIndex((w) => RUNNER_WORD.test(w));
            if (!ws.slice(at + 1).some((w) => !w.startsWith("-")) ? nearCheckout() : runnerCounts(baseName(ws[at]!), ws.slice(at + 1))) return true;
          } else {
            const at = ws.length - (call ? call.split(" ").length : 0);
            if (ws.slice(0, at).some((w, j) => w === "command" && /^-v$/i.test(ws[j + 1] ?? ""))) continue; // `command -v bun`
            if (runnerCounts(baseName(ws[at - 1]!), ws.slice(at))) return true;
          }
        }
      }
    }
  }
  if (budget.used > MAX_WORK && nearCheckout()) return true;
  if (!/cli/i.test(named)) return false;
  // The entry as the command word itself, through any launcher, or in text fed to a shell.
  const originals = [...new Set(words)];
  const word = { test: (w: string) => CLI_BASE_RE.test(w.slice(w.lastIndexOf("/") + 1)) && originals.some((o) => o.toLowerCase() === w && isEntry(o)) };
  return [...cliCalls(text.toLowerCase(), word, false, true, named.toLowerCase())].some((args) => !isReadOnly(args));
}
