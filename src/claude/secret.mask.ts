import { MASKED } from "../server/claude.types.ts";

// The only path from any settings value or text file to the browser (PLAN/17 §5). Fails safe: a false positive only hides
// a harmless value; a false negative leaks a secret.

/** Key names whose value is a secret, on any key at any depth. */
const SECRET_KEY_RE = /token|secret|passw|api[-_]?key|auth|credential|private[-_]?key|cookie|session|bearer/i;
/** Containers whose every value is masked by default. */
const SECRET_CONTAINERS = new Set(["env", "headers"]);
/** A pure `${VAR}` or `${VAR:-default}` reference: the value lives elsewhere, so it is shown. */
const VAR_REF_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}$/;
/** A port, a flag or a count, never a credential. */
const SHORT_NUMBER_RE = /^\d{1,6}$/;
const MIN_RUN = 32;

/** Value shapes of known credentials, matched anywhere in a string. */
const VALUE_PATTERNS: readonly RegExp[] = [
  /\bsk-ant-[\w-]+/,
  /\bsk-[\w-]{8,}/,
  /\b(?:ghp|gho|github_pat)_\w+/,
  /\bxox[abpr]-[\w-]+/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[\w-]*\.[\w-]+\.[\w-]*/,
  /\b[Bb]earer\s+\S+/,
  /:\/\/[^/\s:@]+:[^/\s@]+@/,
];
const VALUE_RE = new RegExp(VALUE_PATTERNS.map((r) => `(?:${r.source})`).join("|"), "g");
/** In prose `https://user:pass@host` is the usual way to write "a URL with credentials", not a credential. */
const PLACEHOLDER_USERINFO_RE = /^:\/\/(?:user(?:name)?|name):(?:pass(?:word|wd)?|<[^>]*>|x+|\*+|\$\{[^}]*\})@$/i;
/** In prose "a Bearer header" is a phrase; a real bearer token is a long run. */
const SHORT_BEARER_RE = /^[Bb]earer\s+\S{1,15}$/;
const proseOk = (m: string): boolean => PLACEHOLDER_USERINFO_RE.test(m) || SHORT_BEARER_RE.test(m);
/** A bare hex run, masked as a likely key. */
const HEX_RE = new RegExp(`\\b[0-9a-fA-F]{${MIN_RUN},}\\b`, "g");
/** In prose a lowercase 40 (git sha-1) or 64 (sha-256) hex run is a hash, not a key. UUIDs never reach MIN_RUN (dashes). */
const HASH_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** Query params named like a credential (`?token=`, `&api_key=`, `&sig=`); the one case-insensitive pattern. */
const QUERY_RE = /[?&][\w.-]*(?:token|key|secret|sig)[\w.-]*=[^&#\s]+/gi;
/**
 * A base64-like run. `/` is left out of the class so plain paths never match.
 * ponytail: a run must mix digits, upper and lower case, so a long kebab name passes; a real key split by `/` into short pieces slips through.
 */
const RUN_RE = new RegExp(`[A-Za-z0-9+_-]{${MIN_RUN},}={0,2}`, "g");
const mixed = (s: string) => /\d/.test(s) && /[A-Z]/.test(s) && /[a-z]/.test(s);

/** True when a string holds any credential-shaped value. */
export function looksSecret(s: string): boolean {
  return maskText(s).masked;
}

/**
 * Replaces every credential-shaped substring of `text` with MASKED; `masked` says whether anything was replaced.
 * `prose` (markdown a person wrote) lets git and sha-256 hashes through; settings values never get that.
 */
export function maskText(text: string, opts: { prose?: boolean } = {}): { text: string; masked: boolean } {
  let masked = false;
  const hit = () => {
    masked = true;
    return MASKED;
  };
  const out = text
    .replace(VALUE_RE, (m) => (opts.prose && proseOk(m) ? m : hit()))
    .replace(HEX_RE, (m) => (opts.prose && HASH_RE.test(m) ? m : hit()))
    .replace(QUERY_RE, hit)
    .replace(RUN_RE, (m) => (mixed(m) ? hit() : m));
  return { text: out, masked };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A value kept inside `env`/`headers`: a boolean, a short number, or a pure variable reference. */
function keptInContainer(value: unknown): boolean {
  if (typeof value === "boolean" || value === null) return true;
  if (typeof value === "number") return Number.isInteger(value) && SHORT_NUMBER_RE.test(String(Math.abs(value)));
  return typeof value === "string" && (SHORT_NUMBER_RE.test(value) || VAR_REF_RE.test(value));
}

function walk(value: unknown, inContainer: boolean): unknown {
  if (inContainer && !isPlainObject(value) && !Array.isArray(value)) return keptInContainer(value) ? value : MASKED;
  if (typeof value === "string") return looksSecret(value) ? MASKED : value;
  if (Array.isArray(value)) return value.map((v) => walk(v, inContainer));
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = maskEntry(k, v, inContainer);
  return out;
}

function maskEntry(key: string, value: unknown, inContainer: boolean): unknown {
  if (SECRET_KEY_RE.test(key) && typeof value !== "boolean" && value !== null) return MASKED;
  return walk(value, inContainer || SECRET_CONTAINERS.has(key));
}

/** Masks one value by its key name (`env`/`headers` mask their children by default), then by value pattern. */
export function maskValue(key: string, value: unknown): unknown {
  return maskEntry(key, value, false);
}

/** A masked deep copy of any JSON value: key names, `env`/`headers` containers and value patterns at every depth. */
export function maskDeep(obj: unknown): unknown {
  return walk(obj, false);
}
