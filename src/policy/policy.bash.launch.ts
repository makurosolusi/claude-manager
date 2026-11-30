// Launcher scanning for the control and push caps (policy.bash.host.ts, policy.bash.ts): finds a call word at a command
// position through env/sudo/xargs/npx/shell -c and similar launchers. Hook fast path: no imports.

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

/** An option that is unknown to LAUNCHERS and may take a separate value (`-x`, `--long`), so the next word may be that value. */
const BARE_OPTION_RE = /^-[a-z]$|^--[a-z][\w-]*$/;
/** `env -S` value glued on (`-Sclaude-manager`, `--split-string=claude-manager`): the rest is the command word. */
const ENV_SPLIT_RE = /^(?:-s|--split-string=)(.+)$/;

/** What callArgs needs besides the words: the call word, where `NAME=value` words go, and when an unread script counts. */
interface CallScan { word: Pick<RegExp, "test">; assigns: string[]; opaque: boolean }

/**
 * Arguments of the `scan.word` call at the command position of `t` (from `start`), [OPAQUE_CALL] when the call can't be
 * read, or null when that command is something else. `assigns` collects the `NAME=value` words skipped on the way.
 * After an unknown option that may take a value (`exec -a x cmd`), both readings are scanned: fails safe.
 */
function callArgs(t: string[], scan: CallScan, start = 0, viaXargs = false): string[] | null {
  let i = start;
  let xargs = viaXargs;
  let ambiguous = -1;
  const assign = () => ASSIGN_RE.test(t[i] ?? "") && scan.assigns.push(t[i]!) > 0;
  for (;;) {
    while (assign()) i++;
    const w = t[i];
    if (w === undefined) return xargs && scan.opaque ? [OPAQUE_CALL] : null; // bare `xargs` runs what stdin names
    if (scan.word.test(w)) return xargs ? [OPAQUE_CALL] : t.slice(i + 1);
    const base = w.slice(w.lastIndexOf("/") + 1);
    if (SHELL_WORD_RE.test(base)) {
      const c = t.findIndex((x, j) => j > i && SHELL_C_RE.test(x));
      if (c < 0) return scan.opaque ? [OPAQUE_CALL] : null; // reads a script from stdin or a file
      i = c + 1; // the quoted script is flattened into the rest of the segment: scan it as a command line
      continue;
    }
    const two = LAUNCHERS.get(`${base} ${t[i + 1]}`);
    const withArg = two ?? LAUNCHERS.get(base);
    if (!withArg) return ambiguous === i ? callArgs(t, scan, i + 1, xargs) : null;
    if (base === "xargs") xargs = true;
    i += two ? 2 : 1;
    for (; i < t.length && (t[i]!.startsWith("-") || assign()); i++) {
      const f = t[i]!;
      if (ASSIGN_RE.test(f)) continue;
      if (base === "env" && (f === "-s" || f === "--split-string")) { i++; break; } // the value is the command line
      const glued = base === "env" ? ENV_SPLIT_RE.exec(f) : null;
      if (glued) { t = [...t]; t[i] = glued[1]!; break; }
      if (withArg.includes(f)) i++;
      else if (BARE_OPTION_RE.test(f)) ambiguous = i + 1;
    }
    if (base === "timeout" && /^\d/.test(t[i] ?? "")) i++;
    // flock and script take a file before the command; never skip the call word itself (fails safe: owner-only)
    if ((base === "flock" || base === "script") && t[i] !== undefined && !scan.word.test(t[i]!)) i++;
  }
}

/** True when some word of `flat` is the call word, so an unread script (OPAQUE_CALL) may run it. */
const hasCallWord = (flat: string, word: Pick<RegExp, "test">) => flat.split(/[\s;&|()<>`]+/).some((w) => word.test(w));

/**
 * Argument texts of every `word` call (claude-manager by default) at a command position in `flat`; `withAssigns` puts its
 * `NAME=value` words first. `opaqueShells`: a shell with no `-c` counts as a call (OPAQUE_CALL) when `opaqueText` (the
 * command before commit messages were stripped; `flat` by default) names the word.
 */
export function* cliCalls(flat: string, word: Pick<RegExp, "test"> = CLI_WORD_RE, withAssigns = false, opaqueShells = true, opaqueText = flat): Generator<string> {
  const opaque = hasCallWord(opaqueText, word);
  for (const seg of flat.split(SEGMENT_SPLIT_RE)) {
    const lines = seg.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const scan: CallScan = { word, assigns: [], opaque: opaque && opaqueShells };
      const args = callArgs(lines.slice(i).join(" ").split(/\s+/).filter(Boolean), scan);
      if (args) yield (withAssigns ? [...scan.assigns, ...args] : args).join(" ");
    }
  }
}
