import { CliError } from "../cli.error.ts";
import type { Caller } from "../control/control.caller.ts";
import { parseVerb } from "../browser/browser.verb.ts";
import { auditBrowser } from "../browser/browser.audit.ts";
import { DASHBOARD_NOTE, DASHBOARD_REFUSED, isDashboardAddress, namesDashboard } from "../browser/browser.dashboard.ts";
import { claimAttach,isOwnerStarted } from "../browser/browser.owner.ts";
import { readSession } from "../browser/browser.registry.ts";

/** Verbs that load a page: their address must be http or https (amendment 11). */
const NAVIGATE_VERBS = ["open", "goto", "navigate"];
/**
 * Verbs never passed on: `stream` would open the live-view port, which only the broker may use; `connect`, `inspect`
 * and `dashboard` attach to, or hand out, Chrome's debugging port or start agent-browser's own dashboard.
 */
const BLOCKED_VERBS = ["stream", "connect", "inspect", "dashboard", "install"];
/** `install` runs the system package manager with sudo through `--with-deps`: only `claude-manager browser install` (owner-only) may. */
const OWNER_VERBS = ["install"];
/** Flags never passed on: `--cdp` attaches to a Chrome by its debugging port, outside the session lock. */
const BLOCKED_FLAGS = ["--cdp"];
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):(.*)$/i;
const HOST_PORT_RE = /^\d+(?:[/?#]|$)/;

/** Writes the deny line of a refused action (verb and reason only: no URL, typed text or query) and returns the error to throw. */
function deny(caller: Caller, verb: string, note: string, error: CliError, rec?: { id: string; profile: string; url: string; owner: { agent: string } }): CliError {
  auditBrowser({ verb, decision: "deny", session: rec?.id ?? "", profile: rec?.profile ?? "", agent: rec?.owner.agent ?? caller.managerAgent ?? "agent", target: rec?.url ?? "", callerId: caller.id, by: caller.id, note });
  return error;
}
const refused = (message: string) => new CliError(message, 1, "conflict", "forbidden");

/** Refuses what only the owner may do (an agent session may not): the CliError carries code "forbidden". */
export function ownerOnly(caller: Caller, what: string, verb: string): void {
  if (caller.agent) throw deny(caller, verb, "owner-only", refused(`${what} is owner-only: run it in your own terminal, not from an agent session.`));
}

/**
 * Refuses an agent that targets a session it did not start; the owner may target any. An owner-started session is
 * the exception: the first agent to use it attaches (claimAttach), any other is refused, and none may close it.
 */
export function assertMine(id: string, caller: Caller, verb: string): void {
  const rec = readSession(id);
  if (!rec || !caller.agent) return;
  if (isOwnerStarted(rec)) {
    if (rec.login) throw deny(caller, verb, "login-session", refused(`Browser ${id} is the owner's login window; agents never use it. Open your own: \`claude-manager browser open <url>\`.`), rec);
    if (verb === "close") throw deny(caller, verb, "owner-started", refused(`Browser ${id} was started by the owner; only they close it. Just stop using it.`), rec);
    if (!claimAttach(id, caller)) throw deny(caller, verb, "attached-other", refused(`Browser ${id} was started by the owner and another agent is using it. Open your own: \`claude-manager browser open <url>\`.`), rec);
    return;
  }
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

/** Verbs whose words are code or commands of their own: an address inside them is looked for. */
const TEXT_VERBS = ["batch", "eval"];
/** True when the words after the verb would take the page to the owner's dashboard (browser.dashboard.ts; what a page does by itself is seen by execVerb). */
const goesToDashboard = (verb: string, words: string[]): boolean =>
  TEXT_VERBS.includes(verb) ? words.some(namesDashboard) : [...NAVIGATE_VERBS, "tab", "record"].includes(verb) && words.some(isDashboardAddress);

/** Throws when a passthrough command line would load a non-http(s) page or (an agent's) the owner's dashboard, touch the stream or reach Chrome's debugging port. */
export function guardVerb(args: string[], caller: Caller): void {
  const p = parseVerb(args);
  const words = args.filter((a) => !a.startsWith("-"));
  const guarded = [...NAVIGATE_VERBS, ...BLOCKED_VERBS, "tab", "cdp-url"];
  if (!p.known && words.some((w) => guarded.includes(w))) throw deny(caller, "other", "unchecked-verb", new CliError("browser: an option before the verb is not known, so the verb cannot be checked. Put the verb first."));
  if (OWNER_VERBS.includes(p.verb)) throw deny(caller, p.verb, "blocked", refused(`browser ${p.verb} is not passed on to agent-browser. The owner runs \`claude-manager browser install [--with-deps]\` in a terminal.`));
  if (BLOCKED_VERBS.includes(p.verb)) throw deny(caller, p.verb, "blocked", refused(`browser ${p.verb} is not available: the live view is run by the dashboard.`));
  if (args.some((a) => BLOCKED_FLAGS.includes(a.split("=")[0]!))) throw deny(caller, p.verb || "other", "blocked", refused("browser --cdp is not available: use the session claude-manager opened for you."));
  const at = p.rest.indexOf(p.verb);
  const after = p.rest.slice(at + 1).filter((a) => !a.startsWith("-"));
  if (p.verb === "get" && after[0] === "cdp-url") throw deny(caller, "get", "blocked", refused("browser get cdp-url is not available: the browser's debugging port is never handed out."));
  const url = NAVIGATE_VERBS.includes(p.verb) ? after[0] : p.verb === "tab" && after[0] === "new" ? after[1] : undefined;
  if (url !== undefined && badScheme(url)) throw deny(caller, p.verb, `scheme:${SCHEME_RE.exec(url.trim())?.[1]?.toLowerCase() ?? "none"}`, new CliError(`only http and https pages can be opened, not ${JSON.stringify(url.slice(0, 40))}`));
  if (caller.agent && goesToDashboard(p.verb, p.rest.slice(at + 1))) throw deny(caller, p.verb, DASHBOARD_NOTE, refused(DASHBOARD_REFUSED));
}
