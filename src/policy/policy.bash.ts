import { SHELL_META_RE, TEST_COMMAND_MAX_CHARS } from "./policy.presets.ts";
import { stripCommitMessages } from "./policy.bash.commit.ts";
import { fileOp } from "./policy.bash.fileops.ts";
import { unquote } from "./policy.bash.host.ts";
import { cliCalls, OPAQUE_CALL } from "./policy.bash.launch.ts";
import { trueWhenSpent } from "./policy.bash.limits.ts";
import type { Capability } from "./policy.types.ts";

// Shell command text → the caps it touches (§3). Hook fast path: presets, the commit-message stripper, host control and
// the launcher scan only. ponytail: text heuristics, not a sandbox; shell Allow is arbitrary code by the owner's choice.
// A secret name counts after a path/argument boundary (`@.env`, `HEAD:.env`, `=.env`) and before any word end
// (`.env-prod`, `.env~`, `.env.local`); `.env.example` is a template, not a secret. `x.env` counts as a whole segment
// only (`my.env.d.ts` passes); `process.env`, `import.meta.env`, `bun.env` and `deno.env` are code, not files.
// Key/credential names keep any suffix (`server.key.bak`) unless it ends in a code extension (`my.key.ts`).
const SEG_START = String.raw`(?:^|[\s/\\=<>'"@:,{(\[\x60])`;
const SEG_END = String.raw`(?=$|[\s'"/;&|()<>\x60~,}:\]#-])`;
const SEG_END_DOT = String.raw`(?=$|[\s'"/;&|()<>\x60~,}:\]#.-])`;
const WORD_END = String.raw`(?=$|[\s'"/;&|()<>\x60,}:\]#])`;
const CODE_EXT = "(?:ts|tsx|js|mjs|cjs|jsx|py|rs|go|md)";
// The runs are bounded by NAME_MAX (255): a longer one is no file name, and an unbounded one backtracks quadratically.
const suffixed = (name: string) => String.raw`${name}(?![\w.~-]{0,255}\.${CODE_EXT}${WORD_END})(?:[.~-][\w.~-]{0,255})?${SEG_END}`;
export const SECRET_CMD_RE = new RegExp(
  [
    `${SEG_START}(?:\\.env(?!\\.example${SEG_END})(?:rc)?|\\.ssh|\\.aws|\\.gcp)${SEG_END_DOT}`,
    String.raw`${SEG_START}(?!(?:process|import\.meta|bun|deno)\.env)[\w.-]+\.env${SEG_END}`,
    `${SEG_START}id_(?:rsa|dsa|ecdsa|ed25519)`,
    suffixed(String.raw`\.(?:pem|key|p12|pfx)`),
    suffixed(String.raw`(?:credentials|service-account)[\w.-]{0,255}?\.json`),
  ].join("|"),
);
/** True when a shell command names a secret path anywhere in its text. */
export const secretCmd = (cmd: string) => SECRET_CMD_RE.test(unquote(cmd).toLowerCase());
const GIT_LOCAL = ["add", "commit", "switch", "checkout", "restore", "stash", "branch"];

export { isHostControl, unquote } from "./policy.bash.host.ts";

/** First non-option word. */
const firstWord = (a: string[]) => a.find((w) => !w.startsWith("-")) ?? "";
/** git global options that take a separate value (lowercased text: `-C` reads as `-c`). */
const GIT_VALUE_OPTS = ["-c", "--git-dir", "--work-tree", "--namespace"];
/** The git subcommand after global options (`git -C dir push` → push). */
function gitSub(a: string[]): string {
  for (let i = 0; i < a.length; i++) {
    if (GIT_VALUE_OPTS.includes(a[i]!)) i++;
    else if (!a[i]!.startsWith("-")) return a[i]!;
  }
  return "";
}
const word = (re: string) => new RegExp(`^(?:.*/)?(?:${re})(?:@[\\w.^~-]*)?$`);
/** Calls that change something outside this machine: the `push` cap. Matched at command position only. */
const PUSH_CALLS: [RegExp, (args: string[]) => boolean][] = [
  [word("git"), (a) => ["push", "send-pack"].includes(gitSub(a))],
  [word("gh"), (a) => firstWord(a) === "release" || (a[0] === "pr" && a[1] === "merge")],
  [word("npm|bun|pnpm|yarn|cargo"), (a) => firstWord(a) === "publish"],
  [word("vercel"), () => true],
  [word("fly|flyctl"), (a) => firstWord(a) === "deploy"],
  [word("docker"), (a) => firstWord(a) === "push"],
];
const PUSH_HINT_RE = /git|gh|publish|vercel|deploy|docker/;

/** True when a command-position segment pushes, publishes, releases, merges a PR or deploys (`grep release x` doesn't). */
export function touchesPush(cmd: string): boolean {
  const flat = unquote(stripCommitMessages(cmd)).toLowerCase();
  if (!PUSH_HINT_RE.test(flat)) return false;
  return trueWhenSpent(() => PUSH_CALLS.some(([re, hit]) => {
    for (const args of cliCalls(flat, re, false, false)) if (hit(args.split(" ").filter(Boolean))) return true;
    return false;
  }));
}

/** §3 step 4: simple = no metacharacter (or stray quote) left after dropping single-quoted spans. */
export const isSimple = (cmd: string) => {
  const rest = cmd.replace(/'[^']*'/g, "");
  return !SHELL_META_RE.test(rest) && !rest.includes("'");
};
const squash = (s: string) => s.trim().split(/\s+/).join(" ");

/**
 * Tools whose `command` input runs in a shell: `Monitor` (a background script streaming events) and `PowerShell`
 * (code.claude.com/docs/en/hooks reads `tool_input.command` for both, checked 2026-11-29).
 */
export const SHELL_TOOLS: readonly string[] = ["Bash", "Monitor", "PowerShell"];

/** Splits on `&&`, `||`, `;`, `|` and newlines outside single quotes; other metacharacters stay in their segment. */
function splitSegments(cmd: string): string[] {
  const segs: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    const two = c + (cmd[i + 1] ?? "");
    if (c === "'") quoted = !quoted;
    if (!quoted && (two === "&&" || two === "||" || c === ";" || c === "|" || c === "\n")) {
      if (two === "&&" || two === "||") i++;
      segs.push(cur);
      cur = "";
    } else cur += c;
  }
  return [...segs, cur].map((s) => s.trim()).filter(Boolean);
}

/** A segment whose program is itself a push call (`git push`, `gh release`, ...): not one wrapped in `sh -c '...'`. */
function pushSegment(ws: string[]): boolean {
  const lower = ws.map((w) => w.toLowerCase());
  return PUSH_CALLS.some(([re, hit]) => re.test(lower[0] ?? "") && hit(lower.slice(1)));
}

const RM_RE = /^(?:.*\/)?rm$/;
/** A short-option cluster with r or R (`-r`, `-rf`, `-fR`; the text is lowercased). */
const RECURSIVE_FLAG_RE = /^-[a-z]*r[a-z]*$/;

/**
 * True when `cmd` runs `rm` with a recursive flag at a command position: quotes and backslashes removed (`\rm`, `'rm'`),
 * through the launchers cliCalls knows (`env -i`, `sudo -u x`, `nice`, `timeout 5`, `nohup`, `command`, `sh -c '...'`).
 * `xargs rm` counts whatever its flags: stdin may add `-r`. Commit messages are stripped first.
 * ponytail: text heuristics. Not detected: `find -delete`, `git rm -r`, `rm` named by a variable (`$RM`) or built by a
 * substitution (`$(echo rm)`). Quoted text holding a separator before `rm -r` (`grep 'a|rm -r' f`) reads as a call: fails safe.
 */
export function recursiveRm(cmd: string): boolean {
  const flat = unquote(stripCommitMessages(cmd)).toLowerCase();
  if (!flat.includes("rm")) return false;
  return trueWhenSpent(() => {
    for (const args of cliCalls(flat, RM_RE, false, false)) {
      if (args === OPAQUE_CALL || args.split(" ").some((w) => w === "--recursive" || RECURSIVE_FLAG_RE.test(w))) return true;
    }
    return false;
  });
}

/**
 * The caps of a shell command's segments: `test` for a configured test command, `git` for local git, `push` for a push
 * call, `read`/`edit` for a backup `cp` or a `diff` (fileOp; `decide` keeps them only in scope), `shell` for anything
 * else (a segment with `$`, a backtick, `()`, a redirect or `&` too). A command whose
 * segments are all classified never touches `shell`, so a push Allow alone runs `git push origin main`. A recursive
 * `rm` (recursiveRm) adds `delete` and `shell`, whatever else the command holds (`rm -rf $DIR`).
 * ponytail: text heuristics; `git push --receive-pack=...` still runs what the owner's push Allow trusts.
 */
export function bashCaps(cmd: string, testCommands: string[]): Capability[] {
  const tests = testCommands.filter((t) => t.trim() && t.length <= TEST_COMMAND_MAX_CHARS && isSimple(t) && !t.includes("'")).map(squash);
  const caps = new Set<Capability>();
  if (recursiveRm(cmd)) caps.add("delete").add("shell");
  for (const seg of splitSegments(cmd)) {
    const ws = squash(seg).split(" ");
    const line = ws.join(" ");
    if (!isSimple(seg)) caps.add("shell");
    else if (tests.some((t) => line === t || line.startsWith(`${t} `))) caps.add("test");
    else if (ws[0] === "git" && GIT_LOCAL.includes(ws[1] ?? "")) caps.add("git");
    else if (pushSegment(ws)) caps.add("push");
    else caps.add(fileOp(ws)?.cap ?? "shell");
  }
  return caps.size ? [...caps] : ["shell"];
}

const MOVES_RE = /(?:^|[\s;&|(])(?:cd|pushd|popd)(?:$|\s)/;
/**
 * Path operands of the command's file operations (fileOp), `~/` expanded with `home`; null when one can't be resolved
 * (`~` without a HOME, or a relative path after a `cd`, which moves what it names).
 */
export function bashFileOps(cmd: string, home: string | undefined): string[] | null {
  const paths = splitSegments(cmd).flatMap((s) => (isSimple(s) ? fileOp(squash(s).split(" "))?.paths ?? [] : []));
  const moved = MOVES_RE.test(cmd);
  if (paths.some((p) => (p.startsWith("~") ? !home : moved && !p.startsWith("/")))) return null;
  return paths.map((p) => (p.startsWith("~/") ? `${home}${p.slice(1)}` : p));
}
