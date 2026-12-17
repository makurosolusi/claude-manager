import { CliError } from "../cli.error.ts";
import type { ParsedVerb } from "./browser.verb.ts";

/** What replaces typed text in anything we print or record. */
export const MASK = "***";
/** Plain text shorter than this is not masked (it would shred ordinary output); a password field or a secret is masked at any length. */
const MASK_MIN_PLAIN = 4;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TYPING_VERBS = new Set(["fill", "type"]);

/** The secret source an agent asked for: an env var of this process, or this process's stdin. */
export interface SecretSource {
  env?: string;
  stdin?: boolean;
}

/** Removes --secret-env NAME / --secret-env=NAME and --secret-stdin from the args; says which was asked. Our flags, never sent on. */
export function splitSecretFlags(args: string[]): { args: string[]; source: SecretSource | null } {
  const out: string[] = [];
  const source: SecretSource = {};
  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!;
    if (tok === "--") {
      out.push(...args.slice(i));
      break;
    }
    if (tok === "--secret-stdin") source.stdin = true;
    else if (tok === "--secret-env" || tok.startsWith("--secret-env=")) {
      const name = tok === "--secret-env" ? args[++i] : tok.slice("--secret-env=".length);
      if (!name || !ENV_NAME_RE.test(name)) throw new CliError("--secret-env needs the NAME of an environment variable (letters, digits, _), not the value");
      source.env = name;
    } else out.push(tok);
  }
  if (source.env && source.stdin) throw new CliError("Use either --secret-env or --secret-stdin, not both");
  return { args: out, source: source.env || source.stdin ? source : null };
}

/** One fill/type call split into what may be shown (flags, selector) and the text that must not be. */
export interface Typing {
  /** Global flags that came before the verb. */
  globals: string[];
  verb: string;
  /** Flags such as --clear and --delay <ms>, wherever the agent put them; sent after the selector (agent-browser reads the first argument as the selector). */
  flags: string[];
  selector: string;
  /** The words to type: the given text, or the secret. */
  text: string[];
}

/** Splits a fill/type command; null for any other verb or when the selector or text is missing (agent-browser then reports its own usage error). */
export function parseTyping(p: ParsedVerb, secret?: string): Typing | null {
  if (!TYPING_VERBS.has(p.verb)) return null;
  const tail = p.rest.slice(p.verbAt + 1);
  const flags: string[] = [];
  const words: string[] = [];
  for (let i = 0; i < tail.length; i++) {
    const tok = tail[i]!;
    if (tok === "--") {
      words.push(...tail.slice(i + 1));
      break;
    }
    if (tok.startsWith("-")) {
      flags.push(tok);
      if (tok === "--delay" && i + 1 < tail.length) flags.push(tail[++i]!);
    } else words.push(tok);
  }
  const selector = words.shift();
  if (secret !== undefined) {
    if (!selector) throw new CliError(`${p.verb} with a secret needs a target, e.g. \`browser ${p.verb} @e3 --secret-env NAME\``);
    if (words.length) throw new CliError("Leave the text out when you pass --secret-env or --secret-stdin: the secret is the text");
    return { globals: p.rest.slice(0, p.verbAt), verb: p.verb, flags, selector, text: [secret] };
  }
  return selector && words.length ? { globals: p.rest.slice(0, p.verbAt), verb: p.verb, flags, selector, text: words } : null;
}

/** The batch command that carries the text on stdin, so it is on no argv (`ps` shows argv). */
export function batchCall(session: string, t: Typing, observe = false): { argv: string[]; stdin: string } {
  return { argv: ["--session", session, ...t.globals, "batch", "--bail", ...(observe ? ["--observe"] : [])], stdin: JSON.stringify([[t.verb, t.selector, ...t.flags, "--", ...t.text]]) };
}

/** Replaces every occurrence of each value, plain and JSON-escaped, with the mask. */
export function mask(text: string, values: string[]): string {
  let out = text;
  for (const v of values) {
    if (!v) continue;
    for (const form of new Set([v, JSON.stringify(v).slice(1, -1)])) out = out.split(form).join(MASK);
  }
  return out;
}

/** The values to hide for this call: the secret always, plain text when it is long enough or the field is a password. */
export function hiddenValues(t: Typing, isSecret: boolean, passwordField: boolean): string[] {
  const whole = t.text.join(" ");
  const all = [whole, ...t.text];
  return isSecret || passwordField ? all : all.filter((v) => v.length >= MASK_MIN_PLAIN);
}

/** True when `get attr <sel> type` printed "password". */
export const isPasswordType = (printed: string): boolean => printed.trim().toLowerCase() === "password";

/** The warning an agent gets after typing plain text into a password field. */
export const passwordWarning = (selector: string): string =>
  `warning: ${selector} is a password field. What you typed is masked here, but never type a password as plain text: use \`browser fill\` with --secret-env, see \`claude-manager guide browser\``;
