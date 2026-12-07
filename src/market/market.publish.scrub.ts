import { hostname, userInfo } from "node:os";
import { home } from "../app.paths.ts";
import { KNOWN_SECRET_SHAPES, redactSecrets } from "../policy/secret.redact.ts";

// What must never leave this machine in a published agent or division. Refused: anything redactSecrets masks, an
// absolute home path (macOS, Linux, Windows `X:\Users\…`, or this machine's real home) and an email address. Warned:
// this machine's user name or host name, which may be a harmless word but often marks a personal note.

export type ScrubRule = "secret" | "home-path" | "email" | "username" | "hostname";
export interface ScrubFinding {
  level: "refuse" | "warn";
  rule: ScrubRule;
  /** Which text: "agent.md", "listing.summary", "division.rules"… */
  where: string;
  /** 1-based line within that text. */
  line: number;
  /** The line with secrets masked, cut to EXCERPT_MAX: safe to show. */
  excerpt: string;
}

/** Who this machine is, for the warnings; injected in tests. */
export interface MachineNames { username: string; hostname: string; home: string }

const EXCERPT_MAX = 120;
/** A name this short or this generic matches ordinary words. */
const NAME_MIN = 3;
const GENERIC_NAMES = new Set(["user", "admin", "root", "runner", "ubuntu", "localhost", "home"]);
const HOME_PATH = /(?:^|[^\w.-])(?:\/Users\/(?!Shared\b)[^\s/'"`]+|\/home\/[^\s/'"`]+|\/root\/|[A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+[^\s\\/'"`]+)/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (name: string) => new RegExp(`(?<![A-Za-z0-9])${escape(name)}(?![A-Za-z0-9])`, "i");
const usable = (name: string) => name.length >= NAME_MIN && !GENERIC_NAMES.has(name.toLowerCase());

export function machineNames(): MachineNames {
  let username = "";
  try {
    username = userInfo().username;
  } catch {
    username = process.env.USER ?? process.env.USERNAME ?? ""; // no passwd entry (some containers): the env is the best guess
  }
  return { username, hostname: hostname().replace(/\.local$/i, ""), home: home() };
}

/** Findings in `text`, labelled `where`; empty when it is safe to upload. */
export function scrubText(text: string, where: string, who: MachineNames = machineNames()): ScrubFinding[] {
  const out: ScrubFinding[] = [];
  const user = usable(who.username) ? wordRe(who.username) : null;
  const host = usable(who.hostname) ? wordRe(who.hostname) : null;
  const homeDir = who.home.length > 1 ? who.home : null;
  text.split(/\r?\n/).forEach((raw, i) => {
    const redacted = redactSecrets(raw);
    const add = (level: ScrubFinding["level"], rule: ScrubRule) =>
      out.push({ level, rule, where, line: i + 1, excerpt: redacted.trim().slice(0, EXCERPT_MAX) });
    if (redacted !== raw) add("refuse", "secret");
    if (HOME_PATH.test(raw) || (homeDir && raw.includes(homeDir))) add("refuse", "home-path");
    if (EMAIL.test(raw)) add("refuse", "email");
    if (user?.test(raw)) add("warn", "username");
    if (host?.test(raw)) add("warn", "hostname");
  });
  return out;
}

/** Findings across several labelled texts. */
export const scrubAll = (texts: Record<string, string>, who?: MachineNames): ScrubFinding[] =>
  Object.entries(texts).flatMap(([where, text]) => scrubText(text, where, who));

/** True when any finding refuses the upload. */
export const refuses = (findings: ScrubFinding[]): boolean => findings.some((f) => f.level === "refuse");

/** One line per refusal, for an error message. */
export const describeRefusals = (findings: ScrubFinding[]): string =>
  findings.filter((f) => f.level === "refuse").map((f) => `${f.where}:${f.line} ${f.rule}`).join(", ");

const SHAPES = KNOWN_SECRET_SHAPES.map((re) => new RegExp(re.source, re.flags.replace("g", "")));
/** Shown instead of the line: the line itself holds the secret, so only its position is reported. */
const CODE_EXCERPT = "(line withheld: it holds a secret or a personal path)";

/**
 * Findings in a code file: refuses only known secret shapes (PEM, URL login, token prefixes), home paths and emails.
 * It never applies the random-string or name=value rules (a sha256 or a `password:` identifier is normal in code) and
 * never rewrites anything.
 */
export function scrubCode(text: string, where: string, who: MachineNames = machineNames()): ScrubFinding[] {
  const homeDir = who.home.length > 1 ? who.home : null;
  const out: ScrubFinding[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const add = (rule: ScrubRule) => out.push({ level: "refuse", rule, where, line: i + 1, excerpt: CODE_EXCERPT });
    if (SHAPES.some((re) => re.test(raw))) add("secret");
    if (HOME_PATH.test(raw) || (homeDir && raw.includes(homeDir))) add("home-path");
    if (EMAIL.test(raw)) add("email");
  });
  return out;
}
