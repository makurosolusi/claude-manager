import { MASKED } from "../server/claude.types.ts";
import {
  AWS_CONTEXT_RE,
  AWS_SECRET_RE,
  BASIC_WORD_RE,
  FLAG_RE,
  FLAG_VALUE_OK_RE,
  FLAG_VALUE_PLACEHOLDER_RE,
  HEX_RE,
  KV_RE,
  KV_VALUE_OK_RE,
  MYSQL_P_RE,
  PEM_RE,
  PROSE_WORD_RE,
  QUERY_RE,
  RUN_RE,
  USERPASS_RE,
  VALUE_RE,
} from "./secret.patterns.ts";

// The only path from any settings value or text file to the browser (PLAN/17 §5). Fails safe: a false positive only hides
// a harmless value; a false negative leaks a secret.

/** Key names whose value is a secret, on any key at any depth. The hook events SessionStart and SessionEnd are exempt. */
const SECRET_KEY_RE = /token|secret|passw|api[-_]?key|auth|credential|private[-_]?key|cookie|session|bearer/i;
/** Hook event names, not credentials. */
const HOOK_EVENT_KEYS = ["SessionStart", "SessionEnd"];
/** Containers whose every value is masked by default. */
const SECRET_CONTAINERS = new Set(["env", "headers"]);
/** A pure `${VAR}` or `${VAR:-default}` reference: the value lives elsewhere, so it is shown. */
const VAR_REF_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}$/;
/** A port, a flag or a count, never a credential. */
const SHORT_NUMBER_RE = /^\d{1,6}$/;

/** In prose `https://user:pass@host` is the usual way to write "a URL with credentials", not a credential. */
const PLACEHOLDER_USERINFO_RE = /^:\/\/(?:user(?:name)?|name):(?:pass(?:word|wd)?|<[^>]*>|x+|\*+|\$\{[^}]*\})@$/i;
/** In prose "a Bearer header" is a phrase; a real bearer token is a long run. */
const SHORT_BEARER_RE = /^[Bb]earer\s+\S{1,7}$/;
const proseOk = (m: string): boolean => PLACEHOLDER_USERINFO_RE.test(m) || SHORT_BEARER_RE.test(m) || BASIC_WORD_RE.test(m);
/** A lowercase 40 (git sha-1) or 64 (sha-256) hex run; a hash only when the context says so (see `hashContext`). UUIDs never reach MIN_RUN (dashes). */
const HASH_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** Text just before a hex run that marks it as a hash: `commit x`, `sha256: x`, `hash x`, `pkg@x`, `#x`, with optional quote or paren. */
const HASH_BEFORE_RE = /(?:commit|sha[-_ ]?\d*|hash|[@#])[\s:=`"'(]*$/i;
/** Fence languages that hold hashes. */
const HASH_FENCE_RE = /^(?:git|diff|patch|log|sha\d*|hash)/i;
/** Line-start graph characters of a `git log --graph`. */
const GRAPH_RE = /^[\s*|\\/]*$/;
/**
 * A base64-like run must mix digits, upper and lower case (`RUN_RE`), so a long kebab name passes.
 * ponytail: a real key split by `/` into short pieces slips through.
 */
const mixed = (s: string) => /\d/.test(s) && /[A-Z]/.test(s) && /[a-z]/.test(s);

/**
 * True when a `key: value` value is not a credential. Settings mode keeps only counts, flag words and `${VAR}`.
 * Prose also keeps placeholders, a short value, and an unquoted plain English word ("Authentication: see below");
 * a quoted value is an explicit assignment, so it is masked from 6 chars.
 * ponytail: prose `password: correcthorse` (one lowercase word) reads as English and slips through.
 */
function kvOk(v: string, prose: boolean): boolean {
  if (v.includes(MASKED) || KV_VALUE_OK_RE.test(v)) return true;
  if (!prose || FLAG_VALUE_PLACEHOLDER_RE.test(v)) return prose;
  if (/^["']/.test(v)) return v.length - 2 < 6;
  const bare = v.replace(/^(?:Basic|Bearer|Token|Digest)[ \t]+/i, "");
  return bare.length < 6 || PROSE_WORD_RE.test(bare);
}

/** True when the hex run at `at` sits next to a hash marker, in a hash-ish fence, or at the start of a git-log-like line. */
function hashContext(text: string, at: number, len: number): boolean {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const before = text.slice(lineStart, at);
  if (HASH_BEFORE_RE.test(before)) return true;
  if (GRAPH_RE.test(before) && /^[ \t]+\S/.test(text.slice(at + len))) return true;
  const fences = [...text.slice(0, at).matchAll(/^```(\w*)/gm)];
  return fences.length % 2 === 1 && HASH_FENCE_RE.test(fences[fences.length - 1]![1]!);
}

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
  const flagOk = (v: string) => FLAG_VALUE_OK_RE.test(v) || (opts.prose === true && FLAG_VALUE_PLACEHOLDER_RE.test(v));
  const out = text
    .replace(PEM_RE, hit)
    .replace(VALUE_RE, (m) => (opts.prose && proseOk(m) ? m : hit()))
    .replace(FLAG_RE, (m, name: string, value: string) => (flagOk(value) ? m : `${name}${hit()}`))
    .replace(KV_RE, (m, head: string, value: string) => (kvOk(value, opts.prose === true) ? m : `${head}${hit()}`))
    .replace(USERPASS_RE, (m, head: string, value: string) => (flagOk(value) ? m : `${head}${hit()}`))
    .replace(MYSQL_P_RE, (m, head: string, value: string) => (flagOk(value) ? m : `${head}${hit()}`))
    .replace(AWS_SECRET_RE, (m, off: number, all: string) => {
      const before = all.slice(Math.max(all.lastIndexOf("\n", off - 1) + 1, off - 60), off);
      return AWS_CONTEXT_RE.test(before) && mixed(m) ? hit() : m;
    })
    .replace(HEX_RE, (m, off: number, all: string) => (opts.prose && HASH_RE.test(m) && hashContext(all, off, m.length) ? m : hit()))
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
  if (!HOOK_EVENT_KEYS.includes(key) && SECRET_KEY_RE.test(key) && typeof value !== "boolean" && value !== null) return MASKED;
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
