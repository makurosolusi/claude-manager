import { TELEGRAM_TOKEN_RE } from "../telegram/telegram.types.ts";

// Credential shapes for secret.mask.ts. A false positive only hides a harmless value; a false negative leaks a secret.

const MIN_RUN = 32;
const SECRET_WORDS = "token|secret|passw|pwd|key|auth";

/** Prefixed tokens: matched by shape alone, so lowercase-only bodies are caught too. */
const PREFIXED = [
  String.raw`\bsk-ant-[\w-]+`,
  String.raw`\bsk-[\w-]{8,}`,
  String.raw`\b[rs]k_(?:live|test)_[\w-]{8,}`,
  String.raw`\bgh[pousr]_[A-Za-z0-9]{20,}`, // any case: GitHub tokens are 36+ chars after the prefix
  String.raw`\b(?:ghp|gho|github_pat)_\w+`,
  String.raw`\bxox[abpr]-[\w-]+`,
  String.raw`\b(?:glpat|xai|pypi)-[\w-]{16,}`,
  String.raw`\b(?:dop_v1|shpat)_[\w-]{16,}`,
  String.raw`\bAIza[\w-]{16,}`,
  String.raw`\b(?:npm|hf)_[A-Za-z0-9]{20,}`, // long on purpose: `npm_config_cache` is a variable name, not a token
  String.raw`\bAKIA[0-9A-Z]{16}\b`,
  String.raw`\beyJ[\w-]*\.[\w-]+\.[\w-]*`,
];

/** Webhook URLs are bearer secrets in their path: the host stays, the path is masked (lookbehind). */
const WEBHOOKS = [
  String.raw`(?<=hooks\.slack\.com\/services\/)[^\s"'<>)]+`,
  String.raw`(?<=discord(?:app)?\.com\/api\/webhooks\/)[^\s"'<>)]+`,
  String.raw`(?<=outlook\.office(?:365)?\.com\/webhook\/)[^\s"'<>)]+`,
];

/** A Telegram bot token (`<bot id>:<35 chars>`): its digits-colon shape is none of the prefixes above. */
const TELEGRAM = [TELEGRAM_TOKEN_RE.source];

const OTHER = [String.raw`\b[Bb]earer\s+\S+`, String.raw`\bBasic\s+[A-Za-z0-9+/=]{8,}`, String.raw`:\/\/[^/\s:@]+:[^/\s@]+@`];

export const VALUE_RE = new RegExp([...PREFIXED, ...WEBHOOKS, ...TELEGRAM, ...OTHER].map((s) => `(?:${s})`).join("|"), "g");

/** A whole PEM private key block; an unterminated BEGIN masks to the end of the text. */
export const PEM_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*)/g;

/**
 * CLI flag or env assignment whose name looks secret: `--api-key abc`, `-token=abc`, `API_KEY=abc`.
 * Whitespace between name and value needs a flag prefix (so prose like "the key is" is clean); a bare name needs `=`.
 * Groups: 1 name and separator (kept), 2 the value (masked).
 */
export const FLAG_RE = new RegExp(
  String.raw`((?<![\w-])--?[\w-]*(?:${SECRET_WORDS})[\w-]*(?:[ \t]+|\s*=\s*)|\b[\w-]*(?:${SECRET_WORDS})[\w-]*\s*=\s*)(?!=)("[^"\n]*"|'[^'\n]*'|\S+)`,
  "gi",
);

/** Query params named like a credential (`?token=`, `&api_key=`, `&sig=`). */
export const QUERY_RE = /[?&][\w.-]*(?:token|key|secret|sig|password|passwd|pwd|auth)[\w.-]*=[^&#\s]+/gi;

/** A bare hex run, masked as a likely key. */
export const HEX_RE = new RegExp(`\\b[0-9a-fA-F]{${MIN_RUN},}\\b`, "g");
/** A base64-like run; `/` is left out so plain paths never match. */
export const RUN_RE = new RegExp(`[A-Za-z0-9+_-]{${MIN_RUN},}={0,2}`, "g");

/** A flag value that is a count, a `${VAR}` reference or (prose only) a placeholder, never a credential. */
export const FLAG_VALUE_OK_RE = /^["']?(?:\d{1,6}|\$\{[^}]*\})["']?$/;
export const FLAG_VALUE_PLACEHOLDER_RE = /^["']?(?:<[^>]*>|x{3,}|\*+|\.{3})["']?$/i;

/**
 * `key: value` and `"key": "value"` (YAML, JSON, HTTP headers) whose key names a secret; `auth(?!ors?\b)` spares "author".
 * A value may open with an auth scheme word (`Authorization: Token abc`). Groups: 1 key and separator (kept), 2 the value.
 * A key starts at a quote or the start of a word. That loses nothing: a match from inside a word also fits from its start,
 * and no earlier match ends inside a word (a value ends at a space, comma, `}`, quote or the end of the text).
 */
export const KV_RE = new RegExp(
  String.raw`((?:["']|(?<![\w.-]))[\w.-]*(?:token|secret|passw|pwd|api[-_]?key|apikey|auth(?!ors?\b)|credential|private[-_]?key|access[-_]?key|client[-_]?secret)[\w.-]*["']?[ \t]*:[ \t]*)("[^"\n]*"|'[^'\n]*'|\$\{[^}]*\}|(?:(?:Basic|Bearer|Token|Digest)[ \t]+)?[^\s,}"']+)`,
  "gi",
);
/** A `key: value` value that is a count, a flag word or a `${VAR}` reference, never a credential. */
export const KV_VALUE_OK_RE = /^["']?(?:\d{1,6}|true|false|null|\$\{[^}]*\})["']?$/i;
/** One plain English word (optionally capitalised): in prose an unquoted value like this is a sentence, not a secret. */
export const PROSE_WORD_RE = /^[A-Z]?[a-z]+[.,;:!?)]*$/;
/** An English word after "Basic" ("Basic authentication"), exempt in prose only. */
export const BASIC_WORD_RE = /^Basic\s+[A-Z]?[a-z]+$/;

/** `curl -u user:pass`, `--user user:pass`, `--proxy-user`: group 1 flag and user (kept), 2 the password. */
export const USERPASS_RE = /((?<![\w-])(?:-u|--(?:proxy-)?user)(?:[ \t]+|=)["']?[^:\s"']+:)("[^"\n]*"|'[^'\n]*'|[^\s"']+)/g;
/** `mysql -phunter2` (password attached, no space); only after a mysql-family command so `find -print` stays clean. */
export const MYSQL_P_RE = /(\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n]*?[ \t]-p)(?!\s)(\S+)/g;

/** A 40-char AWS secret access key; may hold `/` and `+`, so `RUN_RE` misses it. Only masked next to `secret`/`aws` (see mask). */
export const AWS_SECRET_RE = /(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g;
export const AWS_CONTEXT_RE = /secret|aws/i;
