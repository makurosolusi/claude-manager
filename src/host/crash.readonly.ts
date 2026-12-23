import { type Call, shellCalls } from "../policy/policy.shell.ts";

// May an interrupted Bash line be run again without asking (§7.3)? Only when every command in it certainly reads and writes
// nothing. An allow-list on purpose: a command, option or character that is not listed means "not sure", and the chat waits.

const MAX_LINE = 4000;
/** Escapes, substitution, variables, subshells, groups, comments, stdin redirects, control and non-ASCII characters, `>&` into a file. */
const UNSURE_RE = /[^\n\t\x20-\x7e]|[\\`$(){}#<]|>&(?!\d(?:[\s;|&]|$))/;
/** Launchers that leave no trace in the parsed calls. */
const HIDDEN_RE = /(?<![\w-])(?:eval|start|iex|invoke-expression)(?![\w-])/i;
const QUOTED_RE = /'[^']*'|"[^"]*"/g;

const READERS = new Set(["cat", "echo", "grep", "head", "ls", "pwd", "tail", "wc"]);
/** Git verbs that only read, with any revision or path and the options of `GIT_OPTION_RE`. */
const GIT_READS = new Set(["blame", "cat-file", "describe", "diff", "log", "ls-files", "rev-parse", "show", "status"]);
/** Listed, not excluded: git also takes shortened options (`--outp=file` writes, `--ext` runs a program). */
const GIT_OPTION_RE =
  /^(?:--|--(?:stat|shortstat|numstat|name-only|name-status|cached|staged|check|short|branch|oneline|no-color|porcelain|all|graph|decorate|reverse|follow|no-merges|first-parent|abbrev-commit|abbrev-ref|show-toplevel|git-dir|is-inside-work-tree|symbolic-full-name|verify|quiet|others|exclude-standard|modified|tags|always|long)|--(?:max-count|format|pretty|since|until|author|grep|date|short)=[^]*|-(?:s|sb|b|p|w|q|t|e|v|L[\d,]*|\d+|n\d*|U\d+))$/;
const BRANCH_FLAGS = new Set(["--list", "-v", "-vv", "--show-current", "-a", "--all", "-r", "--remotes"]);

const isArg = (w: string) => !w.startsWith("-") || GIT_OPTION_RE.test(w);

function gitReads(words: string[]): boolean {
  let n = 0;
  // Only these two global options: `-c` and `--config-env` can name a program to run.
  while (words[n] === "--no-pager" || words[n] === "-C") n += words[n] === "-C" ? 2 : 1;
  const [verb = "", ...args] = words.slice(n);
  if (GIT_READS.has(verb)) return args.every(isArg);
  // A bare name creates a branch; after `--list` it is only a pattern.
  if (verb === "branch") return args.every((w) => BRANCH_FLAGS.has(w) || (!w.startsWith("-") && args.includes("--list")));
  if (verb === "remote") return args.length === 1 && args[0] === "-v";
  if (verb === "stash") return args[0] === "list" && args.slice(1).every(isArg);
  if (verb === "worktree") return args[0] === "list" && args.slice(1).every((w) => w === "-v" || w === "--porcelain");
  return false;
}

/** `raw` keeps assignments and launchers (`GIT_PAGER=x`, `env`, `sh -c`), so a call with one in front is not listed. */
function reads({ raw, outs }: Call): boolean {
  const [name = "", ...rest] = raw;
  if (outs.some((f) => f !== "/dev/null")) return false;
  return name === "git" ? gitReads(rest) : READERS.has(name);
}

/** True only when the whole sh line certainly reads and nothing else; false also for a line that can't be read for sure. */
export function onlyReads(command: string): boolean {
  if (command.length > MAX_LINE || UNSURE_RE.test(command)) return false;
  if (/["']/.test(command.replace(QUOTED_RE, "")) || HIDDEN_RE.test(command.replace(/['"]/g, ""))) return false;
  const calls = shellCalls(command);
  return calls.length > 0 && calls.every(reads);
}
