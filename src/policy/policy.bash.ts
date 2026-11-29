import { SHELL_META_RE, TEST_COMMAND_MAX_CHARS } from "./policy.presets.ts";
import { stripCommitMessages } from "./policy.bash.commit.ts";
import { unquote } from "./policy.bash.host.ts";
import { MAX_PATH_TOKEN_CHARS } from "./policy.bash.claudecfg.ts";
import type { Capability } from "./policy.types.ts";

// Bash command text heuristics for the hook (§3 steps 1, 2, 4, §10). Hook fast path: no imports beyond presets, the
// commit-message stripper (the owner-only scan skips literal `git commit -m` text) and host control (policy.bash.host.ts).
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

export { isHostControl, unquote } from "./policy.bash.host.ts";

const words = (cmd: string) => unquote(cmd).toLowerCase().split(WORD_SPLIT_RE).filter(Boolean);
/** `http-push`, `pre-release`: the part after the last `-` counts as a word too. */
const tail = (w: string) => w.slice(w.lastIndexOf("-") + 1);

/** §3 step 2: an owner-only word anywhere (stricter than "after git/npm/…"), or `rm` with a recursive flag. */
export function isOwnerOnly(cmd: string, tokens: Set<string>): boolean {
  const ws = words(stripCommitMessages(cmd));
  if (ws.some((w) => tokens.has(w) || tokens.has(tail(w)))) return true;
  if (ws.includes("gh") && ws.some((w) => GH_REMOTE_SUBCOMMANDS.includes(w))) return true;
  if (ws.includes("npm") && ws.some((w) => NPM_ABBREV.some(([full, min]) => w.length >= min && full.startsWith(w)))) return true;
  return recursiveRm(ws);
}

const recursiveRm = (ws: string[]) => ws.includes("rm") && ws.some((w) => w === "--recursive" || RECURSIVE_FLAG_RE.test(w));
/** `rm` with `-r`/`-R`/`-rf`/`--recursive`: owner-only, and never lifted by a push Allow. */
export const isRecursiveRm = (cmd: string) => recursiveRm(words(stripCommitMessages(cmd)));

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
  // A token too long to path-normalise (normalizePaths skips it) can hide `a/../.claude/settings.json`.
  if (flat.split(/\s+/).some((w) => w.length > MAX_PATH_TOKEN_CHARS)) return true;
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

/**
 * Tools whose `command` input runs in a shell, so every Bash floor and the shell cells apply to it: `Monitor` (a
 * background script streaming events) and `PowerShell` (code.claude.com/docs/en/hooks reads `tool_input.command` for
 * both, checked 2026-11-29). PowerShell syntax is read with the Bash heuristics: stricter at worst (more compound).
 */
export const SHELL_TOOLS: readonly string[] = ["Bash", "Monitor", "PowerShell"];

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
