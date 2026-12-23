import type { Call } from "./policy.shell.ts";

// The one exception to "a protected module's name beside a runner is refused" (policy.telegram.ts, #317): a line made only of
// the commands below, where the name is a test file, a diff or a search, and nothing can carry it into a runner. It is an
// allow-list on purpose: a command, option or character that is not listed keeps the refusal (`cd` too: after one that fails
// or runs in a pipe, the hook and the shell disagree about the folder a script is read from). Hook fast path: no imports.

/** A longer line keeps the refusal: nobody types one, and every pattern here stays cheap. */
const MAX_LINE = 4000;
/**
 * What the parser can't split with certainty, or doesn't follow: escapes, substitution, variables (`$?` is only a number),
 * subshells, groups, functions, heredocs, stdin redirects, comments, control and non-ASCII characters, `>&` into a file.
 */
const UNSURE_RE = /[^\n\t\x20-\x7e]|[\\`<(){}#]|\$(?!\?)|>&(?!\d(?:[\s;|&]|$))/;
/** Launchers that leave no trace in the parsed calls, so they are looked for in the text, quotes removed. */
const HIDDEN_RE = /(?<![\w-])(?:eval|start|iex|invoke-expression)(?![\w-])/i;

/** Programs that only print, with any of their options (so not `rg --pre`, `sort -o`, `sed`, `find`). */
const READERS = new Set(["cat", "echo", "grep", "head", "ls", "pwd", "tail", "wc"]);
const GIT_READS = new Set(["diff", "log", "show", "status"]);
/** Listed, not excluded: git also takes shortened options (`--outp=file` writes, `--ext` runs a program). */
const GIT_WORD_RE = /^(?:[\w./:@]\S*|--|--(?:stat|shortstat|numstat|name-only|name-status|cached|staged|check|short|branch|oneline|no-color)|-(?:s|sb|b|p|w|\d+|n\d*|U\d+))$/;

/** Whole commands, words joined by one space (no word holds one itself). Runners take no other option, file or argument. */
const COMMANDS = [
  /^bunx tsc(?=.* --noEmit)(?: --noEmit(?! false)| --pretty(?: true| false)?| (?:-p|--project) [\w./-]+\.json)+$/,
  /^bun(?: run)? (?:\.\/)?scripts\/check\.[\w.]+\.ts$/,
  /^bun test(?!.*\.\.)(?: (?:--bail(?:=\d+)?|--only-failures|--timeout[= ]\d+|(?!-)(?:[\w.-]*\/)*test\/[\w.-]+\.test\.tsx?))+$/,
];

/** One command of the list, with no file read by `<` or written by `>` but /dev/null. `raw`: an assignment or launcher in front fails. */
function isPlain({ raw, ins, outs }: Call): boolean {
  if (ins.length || outs.some((f) => f !== "/dev/null")) return false;
  const [name = "", verb = ""] = raw;
  if (READERS.has(name)) return true;
  if (name === "git") return GIT_READS.has(verb) && raw.slice(2).every((w) => GIT_WORD_RE.test(w));
  if (raw.some((w) => /\s/.test(w))) return false; // `bun "test x"` runs a file of that name, not the tests
  const line = raw.join(" ");
  return COMMANDS.some((re) => re.test(line));
}

/** True when every command of this sh line is a known harmless developer command and the split into `calls` is certain. */
export const isPlainDevLine = (command: string, calls: Call[]): boolean =>
  command.length <= MAX_LINE && !UNSURE_RE.test(command) && !HIDDEN_RE.test(command.replace(/['"]/g, "")) && calls.every(isPlain);
