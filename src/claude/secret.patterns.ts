// Credential shapes for secret.mask.ts. A false positive only hides a harmless value; a false negative leaks a secret.

const MIN_RUN = 32;
const SECRET_WORDS = "token|secret|passw|pwd|key|auth";

/** Prefixed tokens: matched by shape alone, so lowercase-only bodies are caught too. */
const PREFIXED = [
  String.raw`\bsk-ant-[\w-]+`,
  String.raw`\bsk-[\w-]{8,}`,
  String.raw`\b[rs]k_(?:live|test)_[\w-]{8,}`,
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

const OTHER = [String.raw`\b[Bb]earer\s+\S+`, String.raw`:\/\/[^/\s:@]+:[^/\s@]+@`];

export const VALUE_RE = new RegExp([...PREFIXED, ...WEBHOOKS, ...OTHER].map((s) => `(?:${s})`).join("|"), "g");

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
