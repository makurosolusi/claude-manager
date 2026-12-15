import { CliError } from "../cli.error.ts";
import type { Caller } from "../control/control.caller.ts";
import { parseVerb } from "../browser/browser.verb.ts";
import { auditBrowser } from "../browser/browser.audit.ts";
import { readSession } from "../browser/browser.registry.ts";

/** Verbs that load a page: their address must be http or https (amendment 11). */
const NAVIGATE_VERBS = ["open", "goto", "navigate"];
/** Verbs never passed on: `stream` would open the live-view port, which only the broker may use. */
const BLOCKED_VERBS = ["stream"];
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):(.*)$/i;
const HOST_PORT_RE = /^\d+(?:[/?#]|$)/;

/** Writes the deny line of a refused action (verb and reason only: no URL, typed text or query) and returns the error to throw. */
function deny(caller: Caller, verb: string, note: string, error: CliError, rec?: { id: string; profile: string; url: string; owner: { agent: string } }): CliError {
  auditBrowser({ verb, decision: "deny", session: rec?.id ?? "", profile: rec?.profile ?? "", agent: rec?.owner.agent ?? caller.managerAgent ?? "agent", target: rec?.url ?? "", callerId: caller.id, note });
  return error;
}
const refused = (message: string) => new CliError(message, 1, "conflict", "forbidden");

/** Refuses what only the owner may do (an agent session may not): the CliError carries code "forbidden". */
export function ownerOnly(caller: Caller, what: string, verb: string): void {
  if (caller.agent) throw deny(caller, verb, "owner-only", refused(`${what} is owner-only: run it in your own terminal, not from an agent session.`));
}

/** Refuses an agent that targets a session it did not start; the owner may target any. */
export function assertMine(id: string, caller: Caller, verb: string): void {
  const rec = readSession(id);
  if (!rec || !caller.agent) return;
  if (caller.id === null || (rec.owner.callerId ?? null) !== caller.id) throw deny(caller, verb, "not-yours", refused(`Browser ${id} belongs to another session. Use your own: \`claude-manager browser list\`.`), rec);
}

/** Schemes that run or read local things; never mistaken for a host, even when digits follow the colon (`javascript:1/x`). */
const DANGEROUS_SCHEMES = ["javascript", "data", "file", "chrome", "chrome-extension", "about", "view-source", "blob", "filesystem", "devtools"];
/** `localhost` or a dotted name: the only words before a colon that may be a host with a port. */
const looksLikeHost = (word: string) => word === "localhost" || word.includes(".");

/** True for a scheme other than http(s); `localhost:3000/x` and `example.com:8080` are a host and port, not a scheme. */
const badScheme = (url: string): boolean => {
  const m = SCHEME_RE.exec(url.trim());
  if (!m || /^https?$/i.test(m[1]!)) return false;
  const word = m[1]!.toLowerCase();
  const hostWithPort = looksLikeHost(word) && !DANGEROUS_SCHEMES.includes(word) && HOST_PORT_RE.test(m[2]!);
  return !hostWithPort;
};

/** Throws when a passthrough command line would load a non-http(s) page or touch the stream. */
export function guardVerb(args: string[], caller: Caller): void {
  const p = parseVerb(args);
  const words = args.filter((a) => !a.startsWith("-"));
  const guarded = [...NAVIGATE_VERBS, ...BLOCKED_VERBS, "tab"];
  if (!p.known && words.some((w) => guarded.includes(w))) throw deny(caller, "other", "unchecked-verb", new CliError("browser: an option before the verb is not known, so the verb cannot be checked. Put the verb first."));
  if (BLOCKED_VERBS.includes(p.verb)) throw deny(caller, p.verb, "blocked", refused(`browser ${p.verb} is not available: the live view is run by the dashboard.`));
  const at = p.rest.indexOf(p.verb);
  const after = p.rest.slice(at + 1).filter((a) => !a.startsWith("-"));
  const url = NAVIGATE_VERBS.includes(p.verb) ? after[0] : p.verb === "tab" && after[0] === "new" ? after[1] : undefined;
  if (url !== undefined && badScheme(url)) throw deny(caller, p.verb, `scheme:${SCHEME_RE.exec(url.trim())?.[1]?.toLowerCase() ?? "none"}`, new CliError(`only http and https pages can be opened, not ${JSON.stringify(url.slice(0, 40))}`));
}
