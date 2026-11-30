// Launcher scanning for the control and push caps (policy.bash.host.ts, policy.bash.ts): finds a call word at a command
// position through env/sudo/xargs/npx/shell -c and similar launchers. Hook fast path: limits only.

import { Budget } from "./policy.bash.limits.ts";

/**
 * The argument text of a call that can't be read: run by `xargs` (stdin adds arguments) or a script fed to a shell with
 * no `-c` (`echo claude-manager host stop | bash`).
 */
export const OPAQUE_CALL = "\0opaque";

/**
 * A `claude-manager` call counts only as the command word of a shell segment (bare name or a path ending in
 * `/claude-manager`, optional `@version`), so `grep claude-manager README.md`, `cat docs/claude-manager.md` and
 * `echo claude-manager host stop` (echo prints, it runs nothing) are plain text. Segments end at `;&|()<>` or a backtick;
 * a newline starts a new command, but the arguments still run to the segment end (a `\`-continued line keeps going; an
 * extra word only ever makes a call owner-only).
 */
const CLI_WORD_RE = /^(?:.*\/)?claude-manager(?:@[\w.^~-]*)?$/;
const SEGMENT_SPLIT_RE = /[;&|()<>`]/;
export const ASSIGN_RE = /^[a-z_]\w*\+?=/;
/**
 * Shells and interpreters: with `-c` the script is scanned as a command line; without it they read a file or stdin
 * (opaque). node and bun are LAUNCHERS instead: `node x/cli.js` passes the command position on to the script.
 */
const SHELL_WORD_RE = /^(?:sh|bash|zsh|dash|ksh|fish|python[\d.]*|deno|ruby|perl|php|osascript|pwsh)$/;
const SHELL_C_RE = /^-[a-z]*c$/;
/** Words that pass the command position on, with the options that take a separate argument. Shell keywords included (`if x; then claude-manager ...`). */
const LAUNCHERS = new Map<string, string[]>([
  // env -S/--split-string is not listed: its value is a command line, scanned in place (callArgs).
  ["env", ["-u", "-c", "-p"]], ["bunx", []], ["npx", ["-p"]], ["pnpx", []], ["nohup", []], ["time", []], ["exec", ["-a"]],
  ["command", []], ["eval", []], ["xargs", ["-i", "-n", "-p", "-l", "-s", "-d", "-e", "-a"]], ["timeout", ["-s", "-k"]], ["nice", ["-n"]],
  ["sudo", ["-u", "-g", "-h", "-p", "-c", "-d", "-r", "-t"]],
  ["watch", ["-n", "--interval"]], ["setsid", []], ["stdbuf", ["-i", "-o", "-e"]], ["caffeinate", ["-t", "-w"]],
  ["flock", ["-w", "-E", "--timeout", "--conflict-exit-code"]], ["unbuffer", []], ["chronic", []],
  ["script", ["-t"]], // macOS `script [-q] file cmd` (and Linux `script -q -c cmd file`: -c is left as a plain flag)
  // Package runners (two words, `npm exec -- pkg` included) and script runners (`node .../claude-code/cli.js`).
  ["bun x", []], ["pnpm dlx", ["-p", "--package"]], ["yarn dlx", ["-p", "--package"]], ["npm exec", ["-p", "--package", "-c", "--call", "-w", "--workspace"]],
  ["node", ["-r", "--require", "--import", "--loader", "-C", "--conditions"]], ["bun", []], ["bun run", []],
  ...["if", "then", "else", "elif", "while", "until", "do", "!", "{"].map((k): [string, string[]] => [k, []]),
]);

/** Options known to take no value, so the next word is not read as one (`script -q file cmd`). */
const FLAGS = new Map<string, string[]>([["script", ["-q", "-a", "-k", "-r", "-d"]], ["flock", ["-n", "-u", "-o", "-x"]]]);
/** An option that is unknown to LAUNCHERS and may take a separate value (`-x`, `--long`), so the next word may be that value. */
const BARE_OPTION_RE = /^-[a-z]$|^--[a-z][\w-]*$/;
/** `env -S` value glued on (`-Sclaude-manager`, `--split-string=claude-manager`): the rest is the command word. */
const ENV_SPLIT_RE = /^(?:-s|--split-string=)(.+)$/;

/** What a scan needs besides the words: the call word, where `NAME=value` words go, when an unread script counts, and the work left. */
export interface CallScan {
  word: Pick<RegExp, "test">; assigns: string[]; opaque: boolean; budget: Budget;
  /** Positions already read, shared by the starts of one segment: what follows a position doesn't depend on the start. */
  seen?: Set<string>;
}
/** A command position, or (`launcher` set) a position among that launcher's options. */
interface Spot { i: number; xargs: boolean; launcher: string | null }

/** Units of work for one `cliCalls`: about one per word looked at or handed out. */
const SCAN_UNITS = 400_000;

/**
 * Where the arguments of each `scan.word` call start, for a command at `t[start]`; -1 is a call that can't be read
 * (OPAQUE_CALL). Nothing when that command is something else. An option that is unknown to LAUNCHERS and may take a value
 * (`exec -a x cmd`, `env --chdir bash git push`) is read both ways, each once per position: fails safe.
 */
export function* callsAt(t: string[], start: number, scan: CallScan, viaXargs = false): Generator<number> {
  const seen = scan.seen ?? new Set<string>();
  const todo: Spot[] = [{ i: start, xargs: viaXargs, launcher: null }];
  const isAssign = (w: string) => ASSIGN_RE.test(w) && scan.assigns.push(w) > 0;
  for (let s = todo.pop(); s; s = todo.pop()) {
    const key = `${s.i} ${s.xargs} ${s.launcher}`;
    if (seen.has(key)) continue;
    seen.add(key);
    scan.budget.spend();
    let { i, xargs } = s;
    if (s.launcher !== null) {
      const base = s.launcher.split(" ")[0]!;
      const withArg = LAUNCHERS.get(s.launcher)!;
      let done = false;
      for (; i < t.length && (t[i]!.startsWith("-") || isAssign(t[i]!)); i++) {
        scan.budget.spend();
        const f = t[i]!;
        if (ASSIGN_RE.test(f)) continue;
        if (base === "env" && (f === "-s" || f === "--split-string")) { i++; break; } // the value is the command line
        const glued = base === "env" ? ENV_SPLIT_RE.exec(f) : null;
        if (glued) {
          scan.budget.spend(t.length);
          yield* callsAt([...t.slice(0, i), glued[1]!, ...t.slice(i + 1)], i, { ...scan, seen: undefined }, xargs); // other words, so other positions
          done = true;
          break;
        }
        if (withArg.includes(f)) i++;
        else if (BARE_OPTION_RE.test(f) && i + 1 < t.length && !FLAGS.get(base)?.includes(f)) todo.push({ i: i + 2, xargs, launcher: s.launcher }); // the next word is its value
      }
      if (done) continue;
      if (base === "timeout" && /^\d/.test(t[i] ?? "")) i++;
      // flock and script take a file before the command: read with and without it (fails safe)
      if ((base === "flock" || base === "script") && t[i] !== undefined) todo.push({ i: i + 1, xargs, launcher: null });
      todo.push({ i, xargs, launcher: null });
      continue;
    }
    while (i < t.length && isAssign(t[i]!)) { i++; scan.budget.spend(); }
    const w = t[i];
    if (w === undefined) {
      if (xargs && scan.opaque) yield -1; // bare `xargs` runs what stdin names
      continue;
    }
    if (scan.word.test(w)) { yield xargs ? -1 : i + 1; continue; }
    const base = w.slice(w.lastIndexOf("/") + 1);
    if (SHELL_WORD_RE.test(base)) {
      const c = t.findIndex((x, j) => j > i && SHELL_C_RE.test(x));
      scan.budget.spend(c < 0 ? t.length : c); // findIndex walks from the start
      if (c >= 0) todo.push({ i: c + 1, xargs, launcher: null }); // the quoted script is flattened into the rest of the segment: scan it as a command line
      else if (scan.opaque) yield -1; // reads a script from stdin or a file
      continue;
    }
    const two = `${base} ${t[i + 1]}`;
    const launcher = LAUNCHERS.has(two) ? two : LAUNCHERS.has(base) ? base : null;
    if (launcher === null) continue;
    if (base === "xargs") xargs = true;
    todo.push({ i: i + (launcher === two ? 2 : 1), xargs, launcher });
  }
}

/** The words of one segment, and where each of its lines starts (empty lines dropped). */
export function segmentWords(seg: string): { words: string[]; starts: number[] } {
  const words: string[] = [];
  const starts: number[] = [];
  for (const line of seg.split("\n")) {
    const ws = line.split(/\s+/).filter(Boolean);
    if (ws.length) starts.push(words.length);
    for (const w of ws) words.push(w);
  }
  return { words, starts };
}

/** True when some word of `flat` is the call word, so an unread script (OPAQUE_CALL) may run it. */
const hasCallWord = (flat: string, word: Pick<RegExp, "test">) => flat.split(/[\s;&|()<>`]+/).some((w) => word.test(w));

/**
 * Argument texts of every `word` call (claude-manager by default) at a command position in `flat`; `withAssigns` puts its
 * `NAME=value` words first. `opaqueShells`: a shell with no `-c` counts as a call (OPAQUE_CALL) when `opaqueText` (the
 * command before commit messages were stripped; `flat` by default) names the word. Throws ScanBudgetError past SCAN_UNITS.
 */
export function* cliCalls(flat: string, word: Pick<RegExp, "test"> = CLI_WORD_RE, withAssigns = false, opaqueShells = true, opaqueText = flat): Generator<string> {
  const opaque = hasCallWord(opaqueText, word);
  const budget = new Budget(SCAN_UNITS);
  for (const seg of flat.split(SEGMENT_SPLIT_RE)) {
    const { words, starts } = segmentWords(seg);
    // `bun x` on every line passes each start on to the next one: without the shared set every line re-reads all that
    // follow, quadratic up to the budget. The assignments belong to one start, so a caller that wants them shares nothing.
    const seen = withAssigns ? undefined : new Set<string>();
    for (const start of starts) {
      const scan: CallScan = { word, assigns: [], opaque: opaque && opaqueShells, budget, ...(seen ? { seen } : {}) };
      for (const at of callsAt(words, start, scan)) {
        const args = at < 0 ? [OPAQUE_CALL] : words.slice(at);
        budget.spend(args.length + scan.assigns.length);
        yield (withAssigns ? [...scan.assigns, ...args] : args).join(" ");
      }
    }
  }
}
