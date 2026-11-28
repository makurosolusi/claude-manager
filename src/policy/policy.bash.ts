import { SHELL_META_RE, TEST_COMMAND_MAX_CHARS } from "./policy.presets.ts";
import { stripCommitMessages } from "./policy.bash.commit.ts";
import type { Capability } from "./policy.types.ts";

// Bash command text heuristics for the hook (§3 steps 1, 2, 4, §10). Hook fast path: no imports beyond presets and the
// commit-message stripper (the owner-only and host-control scans skip literal `git commit -m` text).
// ponytail: text heuristics, not a sandbox. Odd quoting is normalised by `unquote` first. A secret name counts after a
// path/argument boundary (`@.env`, `HEAD:.env`, `=.env`) and before any word end (`.env-prod`, `.env~`, `.env.local`).
// `x.env` counts as a whole segment only (`my.env.d.ts` passes); `process.env`, `import.meta.env`, `bun.env` and
// `deno.env` are code, not files. Key/credential names keep any suffix (`server.key.bak`) unless it ends in a code
// extension (`my.key.ts`); `json` is deliberately not one, so `x.key.json` (a JWK) stays denied.
const SEG_START = String.raw`(?:^|[\s/\\=<>'"@:,{(\[\x60])`;
const SEG_END = String.raw`(?=$|[\s'"/;&|()<>\x60~,}:\]#-])`;
const SEG_END_DOT = String.raw`(?=$|[\s'"/;&|()<>\x60~,}:\]#.-])`;
const WORD_END = String.raw`(?=$|[\s'"/;&|()<>\x60,}:\]#])`;
const CODE_EXT = "(?:ts|tsx|js|mjs|cjs|jsx|py|rs|go|md)";
const suffixed = (name: string) => String.raw`${name}(?![\w.~-]*\.${CODE_EXT}${WORD_END})(?:[.~-][\w.~-]*)?${SEG_END}`;
export const SECRET_CMD_RE = new RegExp(
  [
    `${SEG_START}(?:\\.env(?:rc)?|\\.ssh|\\.aws)${SEG_END_DOT}`,
    String.raw`${SEG_START}(?!(?:process|import\.meta|bun|deno)\.env)[\w.-]+\.env${SEG_END}`,
    `${SEG_START}id_(?:rsa|dsa|ecdsa|ed25519)`,
    suffixed(String.raw`\.(?:pem|key|p12|pfx)`),
    suffixed(String.raw`(?:credentials|service-account)\.json`),
  ].join("|"),
);
/** Names a glob in the command must not be able to expand to (secret files and owner-only words). */
const GLOB_PROBES = [".env", ".env.local", ".envrc", "id_rsa", "id_ed25519", "credentials.json", "service-account.json"];
const WORD_SPLIT_RE = /[\s;&|()<>$`{}=,:/]+/;
const SHELL_WORD_RE = /[\s;&|()<>`/]+/;
/** `eval` as a command word only (not `policy.eval.ts`, `my-eval.txt`, `evaluation`); `\b` would treat `.`/`-` as a boundary. */
const EVAL_WORD_RE = /(?:^|[\s;&|(`])eval(?=\s|$)/i;
const RECURSIVE_FLAG_RE = /^-[a-z]*r/;
const GIT_LOCAL = ["add", "commit", "switch", "checkout", "restore", "stash", "branch"];
/** `gh <x> <sub>` forms that change the remote like a push does (`gh pr merge`, `gh repo sync`). */
const GH_REMOTE_SUBCOMMANDS = ["merge", "sync"];
/** npm accepts any unique prefix of a command (`npm pub` = publish, checked on npm 11). */
const NPM_ABBREV: [string, number][] = [["publish", 2], ["unpublish", 3]];

/** Quotes and backslashes removed, so `.e""nv`, `.\env` and `"git" push` read as the shell would. */
export const unquote = (cmd: string) => cmd.replace(/[\\'"]/g, "");

const words = (cmd: string) => unquote(cmd).toLowerCase().split(WORD_SPLIT_RE).filter(Boolean);
/** `http-push`, `pre-release`: the part after the last `-` counts as a word too. */
const tail = (w: string) => w.slice(w.lastIndexOf("-") + 1);

/** §3 step 2: an owner-only word anywhere (stricter than "after git/npm/…"), or `rm` with a recursive flag. */
export function isOwnerOnly(cmd: string, tokens: Set<string>): boolean {
  const ws = words(stripCommitMessages(cmd));
  if (ws.some((w) => tokens.has(w) || tokens.has(tail(w)))) return true;
  if (ws.includes("gh") && ws.some((w) => GH_REMOTE_SUBCOMMANDS.includes(w))) return true;
  if (ws.includes("npm") && ws.some((w) => NPM_ABBREV.some(([full, min]) => w.length >= min && full.startsWith(w)))) return true;
  return ws.includes("rm") && ws.some((w) => w === "--recursive" || RECURSIVE_FLAG_RE.test(w));
}

/** `host.sock` as a whole file name: `host.socket.test.ts` and `host.sock.bak` don't count. */
const HOST_SOCK_RE = /host\.sock(?![\w.-])/;
/**
 * A `claude-manager` call counts only as the command word of a shell segment (bare name or a path ending in
 * `/claude-manager`, optional `@version`), so `grep claude-manager README.md`, `cat docs/claude-manager.md` and
 * `echo claude-manager host stop` (echo prints, it runs nothing) are plain text. Segments end at `;&|()<>` or a backtick;
 * a newline starts a new command, but the arguments still run to the segment end (a `\`-continued line keeps going; an
 * extra word only ever makes a call owner-only).
 */
const CLI_WORD_RE = /^(?:.*\/)?claude-manager(?:@[\w.^~-]*)?$/;
const SEGMENT_SPLIT_RE = /[;&|()<>`]/;
const ASSIGN_RE = /^[a-z_]\w*=/;
const SHELL_WORDS = ["sh", "bash", "zsh", "dash"];
const SHELL_C_RE = /^-[a-z]*c$/;
/** Words that pass the command position on, with the options that take a separate argument. Shell keywords included (`if x; then claude-manager ...`). */
const LAUNCHERS = new Map<string, string[]>([
  ["env", ["-u", "-c", "-s"]], ["bunx", []], ["npx", ["-p"]], ["pnpx", []], ["nohup", []], ["time", []], ["exec", []],
  ["command", []], ["xargs", ["-i", "-n", "-p", "-l", "-s", "-d", "-e", "-a"]], ["timeout", ["-s", "-k"]], ["nice", ["-n"]],
  ["sudo", ["-u", "-g", "-h", "-p", "-c", "-d", "-r", "-t"]],
  ["watch", ["-n", "--interval"]], ["setsid", []], ["stdbuf", ["-i", "-o", "-e"]], ["caffeinate", ["-t", "-w"]],
  ["flock", ["-w", "-E", "--timeout", "--conflict-exit-code"]], ["unbuffer", []], ["chronic", []],
  ["script", ["-t"]], // macOS `script [-q] file cmd` (and Linux `script -q -c cmd file`: -c is left as a plain flag)
  ...["if", "then", "else", "elif", "while", "until", "do", "!", "{"].map((k): [string, string[]] => [k, []]),
]);

/** Arguments of the `claude-manager` call at the command position of `t`, or null when that command is something else. */
function callArgs(t: string[]): string[] | null {
  let i = 0;
  for (;;) {
    while (ASSIGN_RE.test(t[i] ?? "")) i++;
    const w = t[i];
    if (w === undefined) return null;
    if (CLI_WORD_RE.test(w)) return t.slice(i + 1);
    const base = w.slice(w.lastIndexOf("/") + 1);
    if (SHELL_WORDS.includes(base)) {
      const c = t.findIndex((x, j) => j > i && SHELL_C_RE.test(x));
      if (c < 0) return null;
      i = c + 1; // the quoted script is flattened into the rest of the segment: scan it as a command line
      continue;
    }
    if (base === "bun" && t[i + 1] === "x") {
      i += 2;
      continue;
    }
    const withArg = LAUNCHERS.get(base);
    if (!withArg) return null;
    i++;
    while (i < t.length && (t[i]!.startsWith("-") || ASSIGN_RE.test(t[i]!))) i += withArg.includes(t[i]!) ? 2 : 1;
    if (base === "timeout" && /^\d/.test(t[i] ?? "")) i++;
    // flock and script take a file before the command; never skip the claude-manager word itself (fails safe: owner-only)
    if ((base === "flock" || base === "script") && t[i] !== undefined && !CLI_WORD_RE.test(t[i]!)) i++;
  }
}

/** Argument texts of every `claude-manager` call at a command position in `flat`. */
function* cliCalls(flat: string): Generator<string> {
  for (const seg of flat.split(SEGMENT_SPLIT_RE)) {
    const lines = seg.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const args = callArgs(lines.slice(i).join(" ").split(/\s+/).filter(Boolean));
      if (args) yield args.join(" ");
    }
  }
}
const MANAGER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** cli.ts answers these before loading any command. */
const GLOBAL_READ_ONLY = ["help", "-h", "--help", "-v", "--version"];
const HELP_FLAGS = ["-h", "--help"];
const sub = (...subs: string[]) => (args: string[]) => subs.includes(args[0] ?? "");
const onlyJson = (args: string[]) => args.every((w) => w === "--json");
/**
 * Allowlist (B1): the only `claude-manager` calls that read without changing the host, policy, config or workers.
 * Every other subcommand (and any future one) is host control. `stats`/`sync` only refresh the derived analytics DB
 * from transcripts already on disk. `workers` lists only with no action: `--json` and at most one manager id (a UUID),
 * so a future action word is owner-only too.
 */
const READ_ONLY = new Map<string, (args: string[]) => boolean>([
  ["doctor", () => true],
  ["stats", () => true],
  ["sync", () => true],
  ["roles", (a) => a.length === 0],
  ["tier", (a) => a.length === 0],
  ["workers", (a) => a.every((w) => w === "--json" || MANAGER_ID_RE.test(w)) && a.filter((w) => w !== "--json").length <= 1],
  ["budget", onlyJson], // `set` and `add` change limits: an agent must not raise its own budget
  ["triage", onlyJson], // `mode` is owner-only
  ["policy", sub("show", "audit")],
  ["sleep", sub("status", "report")],
  ["host", sub("status")],
  ["devices", sub("list")],
  ["projects", sub("list")],
  ["sessions", sub("list")],
]);
/** Owner-only registered commands that still just print usage on `-h`/`--help` (cli.ts checks it before `run`; not `hook`/`mcp`). */
const HELP_ONLY = ["install", "uninstall", "dashboard", "run", "update", "attach"];

/** True when one `claude-manager` call's argument text (lowercased, unquoted) is on the read-only allowlist. */
function isReadOnlyCall(argText: string): boolean {
  const all = argText.trim().split(/\s+/).filter(Boolean);
  if (all.some((w) => w.startsWith("#"))) return false; // a comment or a literal `#`: can't tell which words bash passes
  const [cmd = "", ...args] = all;
  if (!cmd || GLOBAL_READ_ONLY.includes(cmd)) return true;
  if (args.some((w) => HELP_FLAGS.includes(w)) && (READ_ONLY.has(cmd) || HELP_ONLY.includes(cmd))) return true;
  return READ_ONLY.get(cmd)?.(args) ?? false;
}

/** Text that talks to the host socket, or any `claude-manager` call off the read-only allowlist: owner-only like a push. */
export function isHostControl(cmd: string): boolean {
  const flat = unquote(stripCommitMessages(cmd)).toLowerCase();
  if (HOST_SOCK_RE.test(flat)) return true;
  if (!flat.includes("claude-manager")) return false;
  for (const args of cliCalls(flat)) if (!isReadOnlyCall(args)) return true;
  return false;
}

/** Shell glob (`*`, `?`, `[..]`) → regex; a leading wildcard doesn't match a dotfile, as in bash without dotglob. */
function globRe(glob: string): RegExp {
  const body = glob.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\[!/g, "[^");
  return new RegExp(`^${/^[*?[]/.test(glob) ? "(?!\\.)" : ""}${body}$`, "i");
}

/**
 * True when the text can't show what runs: an expansion (`$`, backtick, `eval`), brace expansion, or a glob that could
 * expand to an owner-only word or a secret file name. Such a command never ends in `allow` (rule `owner-check-uncertain`),
 * because the owner-only and secret floors only see the literal text (`git pu$(true)sh`, `git pus?`, `cat .en?`).
 * ponytail: shell=allow is still arbitrary code (`base64 -d | sh`, a script file); this closes the inline-text forms only.
 */
export function isUncertain(cmd: string, tokens: Set<string>): boolean {
  const flat = unquote(cmd);
  if (/[$`]/.test(flat) || EVAL_WORD_RE.test(flat) || /\{[^}]*,[^}]*\}/.test(flat)) return true;
  const probes = [...GLOB_PROBES, ...tokens];
  return flat.split(SHELL_WORD_RE).filter((w) => /[*?[]/.test(w)).some((w) => {
    let re: RegExp;
    try {
      re = globRe(w);
    } catch (err) {
      if (err instanceof SyntaxError) return true; // e.g. an unclosed `[`: can't tell what it expands to
      throw err;
    }
    return probes.some((p) => re.test(p));
  });
}

/** §3 step 4: simple = no metacharacter (or stray quote) left after dropping single-quoted spans. */
export const isSimple = (cmd: string) => {
  const rest = cmd.replace(/'[^']*'/g, "");
  return !SHELL_META_RE.test(rest) && !rest.includes("'");
};
const squash = (s: string) => s.trim().split(/\s+/).join(" ");

/** Capability of a Bash command; compound commands fall to `shell`. */
export function bashCap(cmd: string, testCommands: string[]): { cap: Capability; compound: boolean } {
  if (!isSimple(cmd)) return { cap: "shell", compound: true };
  const ws = squash(cmd).split(" ");
  const line = ws.join(" ");
  const tests = testCommands.filter((t) => t.trim() && t.length <= TEST_COMMAND_MAX_CHARS && isSimple(t) && !t.includes("'")).map(squash);
  if (tests.some((t) => line === t || line.startsWith(`${t} `))) return { cap: "test", compound: false };
  if (ws[0] === "git" && GIT_LOCAL.includes(ws[1] ?? "")) return { cap: "git", compound: false };
  return { cap: "shell", compound: false };
}
