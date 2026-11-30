import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { realPathCached } from "./policy.bash.claudecfg.ts";
import { callsAt, cliCalls, segmentWords, type CallScan } from "./policy.bash.launch.ts";
import { Budget, MAX_PATH_CHARS, ScanBudgetError } from "./policy.bash.limits.ts";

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
/** Work units per command (words read, path levels, file checks and reads); past it the command counts: a slow hook would time out and fail open. */
const MAX_WORK = 200_000;
const STAT_WORK = 20;
const SCRIPT_WORK = 500;
const MAX_EXEC_DEPTH = 8;
/** Case variants of one entry path that are looked up; more than that counts. */
const MAX_SPELLINGS = 8;
/** Words read after one runner call; what lies past it can't be shown harmless. */
const ARG_WINDOW = 256;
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

const home = (p: string) => (/^~(?=\/|$)/.test(p) && process.env.HOME ? `${process.env.HOME}${p.slice(1)}` : p.replace(/^file:\/\//, ""));

/** True when `text` (unquoted, original case) runs a checkout's CLI entry with anything but a read-only call. `named`: the text before commit messages were stripped. */
export function runsSourceCli(text: string, named: string, cwd: string | undefined, isReadOnly: (args: string) => boolean): boolean {
  try {
    return scanSource(text, named, cwd, isReadOnly, 0, new Budget(MAX_WORK));
  } catch (err) {
    // Out of budget, or a bug here: either way the command was not shown harmless, so it counts.
    if (!(err instanceof ScanBudgetError)) process.stderr.write(`claude-manager hook: source-run check failed (${(err as Error).name}); counted as control\n`);
    return true;
  }
}

function scanSource(text: string, named: string, cwd: string | undefined, isReadOnly: (args: string) => boolean, depth: number, budget: Budget): boolean {
  if (!HINT_RE.test(named)) return false;
  if (depth > MAX_EXEC_DEPTH) throw new ScanBudgetError("nested too deep");
  const spent = (n: number) => budget.spend(n);
  const fits = (p: string) => {
    if (p.length > MAX_PATH_CHARS) throw new ScanBudgetError("path too long");
    return p;
  };
  const exists = (p: string) => (spent(STAT_WORK), existsSync(fits(p)));
  const isCheckoutSrc = (dir: string) => exists(join(fits(dir), "policy", "policy.compile.ts"));
  const at = (dir: string, to: string) => (spent(1 + (fits(to).length >> 6)), fits(resolve(dir, to)));
  const dirs = new Set([cwd ?? process.cwd()]);
  const moved = CD_RE.test(text);
  let lost = false; // a directory change that can't be followed
  for (const [, t = ""] of text.matchAll(DIR_RE)) {
    spent(1);
    const to = home(t);
    if (!to || /^[-~]/.test(to) || GLOB_RE.test(to) || to.includes("$") || dirs.size >= MAX_DIRS) lost = true;
    else for (const d of [...dirs]) dirs.add(at(d, to));
  }
  if (/\bcdpath\b/i.test(text)) lost = true;

  /** The checkout that holds `dir`, or null; one stat per level, once per directory. */
  const roots = new Map<string, string | null>();
  const rootOf = (dir: string): string | null => {
    const walked: string[] = [];
    let root: string | null | undefined;
    for (let d = dir; root === undefined; d = dirname(d)) {
      root = roots.get(d);
      if (root !== undefined) break;
      walked.push(d);
      if (isCheckoutSrc(join(d, "src"))) root = d;
      else if (dirname(d) === d) root = null;
    }
    for (const d of walked) roots.set(d, root);
    return root;
  };
  const words = named.split(WORD_SPLIT_RE).filter(Boolean);
  spent(words.length);
  let near: boolean | undefined;
  /** True when the working directory, a `cd` target or a path argument is inside a checkout. */
  const nearCheckout = (): boolean => {
    if (near !== undefined) return near;
    const paths = [...new Set(words.filter((w) => w.includes("/") && !UNKNOWN_RE.test(w)))];
    return (near = [...dirs].some((d) => rootOf(d) !== null) || paths.length > MAX_PATH_WORDS || paths.some((w) => [...dirs].some((d) => rootOf(at(d, home(w))) !== null)));
  };
  const srcDirs = new Map<string, boolean>();
  const inSrc = (dir: string) => srcDirs.get(dir) ?? srcDirs.set(dir, [...dirs].some((d) => isCheckoutSrc(at(d, home(dir))))).get(dir)!;

  /** True when `w` is, or may expand to, the entry. */
  const isEntry = (w: string): boolean => {
    spent(1);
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
  /** The words of the call being read are cut off at ARG_WINDOW. */
  let cut = false;
  const runs = (args: string[]) => cut || !isReadOnly(args.join(" ").toLowerCase());

  /** The entry among a package runner's arguments (`npx tsx src/cli.ts`); with none, it may read a program from stdin. */
  const anyArg = (ws: string[]): boolean => {
    spent(ws.length);
    const first = ws.findIndex((w) => !w.startsWith("-"));
    const tool = baseName(ws[first] ?? "");
    if (READERS.includes(tool) && ws.slice(0, first).every((w) => w === "--bun" || w === "-y" || w === "--yes")) return false;
    if (RUNNERS.includes(tool) && !ANY_ARG.includes(tool) && runnerCounts(tool, ws.slice(first + 1))) return true;
    const hit = ws.findIndex(isEntry);
    if (hit >= 0) return runs(ws.slice(hit + 1));
    if (cut && namesEntry()) return true;
    return !ws.some((w, i) => i > first && w !== "-" && !w.startsWith("-")) && !ws.some((w) => VERSION_FLAGS.includes(w)) && namesEntry();
  };
  /** A package.json script, expanded with its arguments and read as a command in that checkout. */
  const scriptCounts = (name: string, rest: string[]): boolean =>
    [...new Set([...dirs].map(rootOf))].some((root) => {
      if (root === null) return false;
      spent(SCRIPT_WORK);
      let scripts: Record<string, string> = {};
      try {
        scripts = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
      } catch (err) {
        if (err instanceof ScanBudgetError) throw err;
        return (err as NodeJS.ErrnoException).code !== "ENOENT"; // an unreadable manifest proves nothing
      }
      if (!Object.hasOwn(scripts, name)) return false;
      if (depth >= MAX_SCRIPT_DEPTH) return true;
      const args = rest[0] === "--" ? rest.slice(1) : rest;
      const body = `${scripts[`pre${name}`] ?? ""};${scripts[name]} ${args.join(" ")};${scripts[`post${name}`] ?? ""}`.replace(/[\\'"]/g, "");
      return scanSource(body, body, root, isReadOnly, depth + 1, budget);
    });
  /** A file or script name at the target position. */
  const targetCounts = (w: string, rest: string[]): boolean => {
    if (isEntry(w)) return runs(rest);
    if (w === "-" || /^\/(?:dev|proc)\//.test(w)) return namesEntry();
    if (w.includes("/node_modules/") || w.startsWith("node_modules/")) return anyArg([w, ...rest]);
    if (!w.includes("/") && scriptCounts(w, rest)) return true;
    if (!/[/.]/.test(w) || GLOB_RE.test(w) || UNKNOWN_RE.test(w)) return false;
    const files = [...dirs].map((d) => at(d, home(w)));
    const found = files.filter(exists);
    // A link to the entry; a missing file beside it (`src/@(cli).ts`) or one this command may make from it (`cp`, `ln`).
    if (found.some((f) => { spent(STAT_WORK); const real = realPathCached(f); return real !== f && isEntry(real); })) return runs(rest);
    return found.length === 0 && (files.some((f) => isCheckoutSrc(dirname(f))) || namesEntry());
  };
  const subCounts = (runner: string, w: string, rest: string[]): boolean => {
    if (runner === "npm") {
      if (NPM_SCRIPTS.includes(w)) return scriptCounts(/^ts?t?$/.test(w) ? "test" : w, rest);
      return PASS_ON.includes(w) ? runnerCounts("run", rest) : PACKAGE_SUBS.includes(w) && anyArg(rest);
    }
    if (runner !== "run") {
      if (SAFE_SUBS[runner]?.includes(w)) return false;
      if (runner === "bun" && w === "exec") return scanSource(rest.join(" "), named, [...dirs][0], isReadOnly, depth + 1, budget);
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
      spent(ws.length - i);
      const w = ws[i]!;
      if (w.startsWith("-") && w !== "-") {
        if (EVAL_FLAGS.includes(w.replace(/=.*/s, "")) && runner !== "npm") return namesEntry();
        continue;
      }
      if (subCounts(runner, w, ws.slice(i + 1))) return true;
      if (!/^-[^=]*[^=-][^=]*$/.test(ws[i - 1] ?? "")) return false;
    }
    return cut || namesEntry(); // no sure target: the program may come from stdin, or lies past the window
  };

  for (const seg of text.split(/[;&|()<>`]/)) {
    const { words: ws, starts } = segmentWords(seg); // a call's arguments run on to the segment end: a `\`-continued line
    spent(ws.length + 1);
    if (!ws.some(RUNNER_WORD.test)) continue;
    const lower = ws.map((w) => w.toLowerCase());
    const execs = ws.flatMap((w, j) => (/^-(?:exec|ok)(?:dir)?$/.test(w) ? [j + 1] : [])); // find
    for (const start of [...starts, ...execs]) {
      const scan: CallScan = { word: RUNNER_WORD, assigns: [], opaque: false, budget };
      for (const hit of callsAt(lower, start, scan)) {
        const opaque = hit < 0; // xargs: stdin adds words, so only a target that is already named is known
        let from = hit;
        if (opaque) {
          for (from = start; !RUNNER_WORD.test(ws[from]!); from++) spent(1);
          from++;
        } else {
          let probe = false; // `command -v bun`
          for (let j = start; j < from; j++) { spent(1); probe ||= ws[j] === "command" && /^-v$/i.test(ws[j + 1] ?? ""); }
          if (probe) continue;
        }
        const args = ws.slice(from, from + ARG_WINDOW);
        spent(args.length);
        cut = from + ARG_WINDOW < ws.length;
        if (opaque && !args.some((w) => !w.startsWith("-")) ? nearCheckout() : runnerCounts(baseName(ws[from - 1]!), args)) return true;
      }
    }
  }
  cut = false;
  if (!/cli/i.test(named)) return false;
  // The entry as the command word itself, through any launcher, or in text fed to a shell.
  const originals = new Map<string, string[]>();
  for (const o of new Set(words)) {
    if (!CLI_BASE_RE.test(o.slice(o.lastIndexOf("/") + 1))) continue;
    const spellings = originals.get(o.toLowerCase()) ?? [];
    if (spellings.length >= MAX_SPELLINGS) throw new ScanBudgetError("too many spellings of one path");
    originals.set(o.toLowerCase(), [...spellings, o]);
  }
  const word = { test: (w: string) => CLI_BASE_RE.test(w.slice(w.lastIndexOf("/") + 1)) && (originals.get(w) ?? []).some(isEntry) };
  for (const args of cliCalls(text.toLowerCase(), word, false, true, named.toLowerCase())) if (!isReadOnly(args)) return true;
  return false;
}
