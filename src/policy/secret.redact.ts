// Secret redaction for text that is kept (the audit's command summary). Hook fast path: no imports.
// ponytail: pattern-based, so a secret of an unknown shape that is short and plain can slip through; the summary is
// capped and owner-only, and a new pattern goes here when one is seen.

/** What a redacted value is replaced with. */
export const REDACTED = "***";

const NAME = "[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|PASS|CREDENTIALS?)[A-Za-z0-9_]*";
const PATTERNS: [RegExp, string][] = [
  // https://user:pass@host → https://***@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${REDACTED}@`],
  // API_KEY=v, export GH_TOKEN="v", db_password='v'
  [new RegExp(`\\b(${NAME})=("[^"]*"|'[^']*'|\\S+)`, "gi"), `$1=${REDACTED}`],
  // --password v, --api-key=v, --token v, -p'v' is left alone (too short to tell from other flags)
  [/(--?(?:[a-z0-9]+-)*(?:password|passwd|token|secret|api-?key|access-?key|auth)(?:[=\s]+))("[^"]*"|'[^']*'|\S+)/gi, `$1${REDACTED}`],
  // Authorization: Bearer v / Basic v
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${REDACTED}`],
  // Well-known token shapes: OpenAI/Anthropic sk-, GitHub, GitLab, Slack, AWS access key ids, Google API keys, JWTs.
  [/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
];
/** A run of 32+ token characters with a letter and a digit and no separator: a key or random id. Paths (`/`), kebab and dotted names are not. */
const LONG_RANDOM = /(?<![A-Za-z0-9_+/=-])(?=[A-Za-z0-9_+=]*[0-9])(?=[A-Za-z0-9_+=]*[A-Za-z])[A-Za-z0-9_+=]{32,}(?![A-Za-z0-9_+/=-])/g;

/** Hex of at most 40 characters (a git SHA-1, full or short) is kept: commands name commits. Longer hex, or hex in a secret-named assignment or flag, is still masked. */
const HEX_KEEP_MAX = 40;
const isGitHash = (s: string) => s.length <= HEX_KEEP_MAX && /^[0-9a-f]+$/i.test(s);

/** `text` with credentials replaced by `***`: URL logins, secret-named assignments and flags, bearer values, known token shapes and long random strings. */
export function redactSecrets(text: string): string {
  return PATTERNS.reduce((t, [re, to]) => t.replace(re, to), text).replace(LONG_RANDOM, (m) => (isGitHash(m) ? m : REDACTED));
}

/** Longest input the redactor reads; a longer command is cut first, so its cost stays bounded. */
const SCAN_MAX = 4000;

/** One line, redacted, cut to `max` characters with "…": what the audit keeps of a shell command. */
export function commandSummary(command: string, max: number): string {
  const one = redactSecrets(command.slice(0, SCAN_MAX).replace(/\s+/g, " ").trim());
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}
