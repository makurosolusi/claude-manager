// Secret redaction for text that is kept (the audit's command summary, target and project). Hook fast path: no imports.
// ponytail: pattern-based, so a secret of an unknown shape that is short and plain can slip through; the summary is
// capped and owner-only, and a new pattern goes here when one is seen. On a secret-named key it over-redacts on purpose.

/** What a redacted value is replaced with. */
export const REDACTED = "***";

/** A value as a shell or JSON writes it: quoted (spaces kept), or a word with backslash-escaped spaces. */
const VALUE = String.raw`("[^"]*"|'[^']*'|(?:\\\s|\S)+)`;
/** Environment-style names that hold a secret. */
const NAME = "[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|PASS|CREDENTIALS?)[A-Za-z0-9_]*";
/** JSON/dict keys that hold a secret (any case): *pass*, *secret*, *token*, *key*, *auth*, cookie, session. */
const JSON_KEY = String.raw`[^"'\s:]*(?:pass|secret|token|key|auth|cookie|session)[^"'\s:]*`;
/** Programs whose `-p` carries a password (psql's is the port: over-redacting it is harmless). */
const P_FLAG_PROGRAMS = String.raw`(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump|psql|pg_dump|sshpass|(?:docker|podman|nerdctl|buildah)\s+login)`;
const UNTIL_NEXT_COMMAND = "[^;&|]*?";

const PEM_BLOCK = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g;
const URL_LOGIN = /\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/@:]*:\S*|[^\s/@:]+)@(?=[^\s@/]*(?:[/?#\s]|$))/gi;
const TOKEN_SHAPE = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})/g;
const JWT_SHAPE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;

/** Shapes that are a secret wherever they appear (PEM, URL login, token prefixes, JWT): what a code scan may refuse without false alarms. Global regexes: copy before `.test`. */
export const KNOWN_SECRET_SHAPES: readonly RegExp[] = [PEM_BLOCK, URL_LOGIN, TOKEN_SHAPE, JWT_SHAPE];

const PATTERNS: [RegExp, string][] = [
  // Whole PEM blocks (a cut-off one up to the end).
  [PEM_BLOCK, REDACTED],
  // https://user:pass@host → https://***@host, up to the last `@` before the host (the password may hold `@` or `/`);
  // a user name alone counts too. scp-style `git@github.com:org/repo` has no scheme and is left alone.
  [URL_LOGIN, `$1${REDACTED}@`],
  // Headers: Authorization, Proxy-Authorization, Cookie, Set-Cookie, X-*-Key, *-Token; the value runs to the closing quote.
  // Name parts are bounded ({0,64}) so a long run of name characters can't make the scan quadratic.
  [/(?<![A-Za-z0-9-])((?:Proxy-)?Authorization|Set-Cookie|Cookie|X-[A-Za-z0-9-]{0,64}?-?Key|[A-Za-z0-9-]{0,64}-Token)(\s*:\s*)[^"'\n]+/gi, `$1$2${REDACTED}`],
  // "password": "v", 'api_key': v, "authToken":123
  [new RegExp(String.raw`(["'])(${JSON_KEY})\1(\s*:\s*)("[^"]*"|'[^']*'|[^\s,}\]]+)`, "gi"), `$1$2$1$3${REDACTED}`],
  // API_KEY=v, export GH_TOKEN="v", PASSWORD=a\ b
  [new RegExp(String.raw`\b(${NAME})=${VALUE}`, "gi"), `$1=${REDACTED}`],
  // --password v, --pass=v, --passphrase v, --api-key=v, --token v, --client-secret v
  [new RegExp(String.raw`(--?(?:[a-z0-9]+-)*(?:pass(?:word|wd|phrase)?|token|secret|api-?key|access-?key|auth)(?:=|\s+))${VALUE}`, "gi"), `$1${REDACTED}`],
  // password: v / secret = v / api_token: "v" (YAML, INI, TOML)
  [/(?<![A-Za-z0-9_-])([A-Za-z0-9_-]{0,64}(?:password|passwd|secret|token)[A-Za-z0-9_-]{0,64})(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, `$1$2${REDACTED}`],
  // mysql -pv / -p v, sshpass -p v, docker login -p v, psql …
  [new RegExp(String.raw`\b(${P_FLAG_PROGRAMS}\b${UNTIL_NEXT_COMMAND}\s-p)(\s*)${VALUE}`, "gi"), `$1$2${REDACTED}`],
  // redis-cli -a v
  [new RegExp(String.raw`\b(redis-cli\b${UNTIL_NEXT_COMMAND}\s-a)(\s*)${VALUE}`, "gi"), `$1$2${REDACTED}`],
  // curl -u user:pass, --user user:pass (a bare user name prompts for the password, so only user:pass is masked)
  [/(\s(?:-u\s*|--user(?:=|\s+)))("[^"]*:[^"]*"|'[^']*:[^']*'|[^\s:]+:\S*)/g, `$1${REDACTED}`],
  // Bearer v (any length) / Basic v / Token v outside a header
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/g, `$1 ${REDACTED}`],
  [/\b(Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${REDACTED}`],
  // Well-known token shapes: OpenAI/Anthropic sk-, GitHub, GitLab, Slack, AWS access key ids, Google API keys, JWTs.
  [TOKEN_SHAPE, REDACTED],
  [JWT_SHAPE, REDACTED],
];

/** A run of 32+ token characters with a letter and a digit and no separator: a key or random id. Paths (`/`), kebab and dotted names are not. */
const LONG_RANDOM = /(?<![A-Za-z0-9_+/=-])(?=[A-Za-z0-9_+=]*[0-9])(?=[A-Za-z0-9_+=]*[A-Za-z])[A-Za-z0-9_+=]{32,}(?![A-Za-z0-9_+/=-])/g;
/** 20+ base64 characters with a `/`, `+` or `=` in them (base64 values, AWS secret keys); kept unless they look random (below). */
const BASE64_LIKE = /(?<![A-Za-z0-9+/=._~-])[A-Za-z0-9+/]{20,}={0,2}(?![A-Za-z0-9+/=._-])/g;
const ENTROPY_MIN = 3.8; // bits per character; random base64 is ~5, a path or a word list is lower

/** Hex of at most 40 characters (a git SHA-1, full or short) is kept: commands name commits. Longer hex, or hex in a secret-named assignment or flag, is still masked. */
const HEX_KEEP_MAX = 40;
const isGitHash = (s: string) => s.length <= HEX_KEEP_MAX && /^[0-9a-f]+$/i.test(s);

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts.values()].reduce((h, n) => h - (n / s.length) * Math.log2(n / s.length), 0);
}
/** Random-looking base64: a `/`, `+` or `=`, upper and lower case and a digit, and high entropy. A path starting with `/` is not. */
const looksRandom = (s: string) =>
  /[+/=]/.test(s) && !s.startsWith("/") && /[A-Z]/.test(s) && /[a-z]/.test(s) && /[0-9]/.test(s) && entropy(s) >= ENTROPY_MIN;

/** `text` with credentials replaced by `***`: PEM blocks, URL logins, secret headers, JSON keys, assignments and flags, known token shapes and random strings. */
export function redactSecrets(text: string): string {
  return PATTERNS.reduce((t, [re, to]) => t.replace(re, to), text)
    .replace(BASE64_LIKE, (m) => (looksRandom(m) ? REDACTED : m))
    .replace(LONG_RANDOM, (m) => (isGitHash(m) ? m : REDACTED));
}

/** Longest input the redactor reads; a longer command is cut first, so its cost stays bounded. */
const SCAN_MAX = 4000;

/** One line, redacted, cut to `max` characters with "…": what the audit keeps of a shell command. */
export function commandSummary(command: string, max: number): string {
  const one = redactSecrets(command.slice(0, SCAN_MAX).replace(/\s+/g, " ").trim());
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}
