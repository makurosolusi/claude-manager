import { existsSync } from "node:fs";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { managersSettings } from "../config/config.managers.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { nodesDir, openNodesDb } from "../nodes/nodes.db.ts";
import { listDashboards } from "../server/dashboard.registry.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { pageState } from "./browser.observe.ts";
import { updateSession, type StoredSession } from "./browser.registry.ts";

// T-985: an agent's browser does not show the owner's own dashboard, where people's private chats are. Which addresses are
// the dashboard's, the refusal, and the check for a page that got there by a link, a redirect or a script.

/** DEFAULT_DASHBOARD_PORT (dashboard.api.ts), literal so the browser commands do not load the server; policy.people.test.ts compares them. */
export const DASHBOARD_PORT_DEFAULT = 5757;
/** The deny note of a refusal in the audit log and the ledger. */
export const DASHBOARD_NOTE = "owner-dashboard";
export const DASHBOARD_REFUSED =
  "this is the owner's own dashboard; agents' browsers do not open or read it. To test the dashboard, start a copy on another port with a temporary HOME and open that one.\n" +
  "Next: HOME=$(mktemp -d) claude-manager dashboard --port <free port>, then claude-manager browser open http://127.0.0.1:<free port>/";
/** Verbs that take a browser off the dashboard; they still run there. */
const LEAVE_VERBS: readonly string[] = ["open", "goto", "navigate", "back", "tab", "close"];
/** What ends an address inside code or a JSON list. */
const TEXT_SPLIT_RE = /[\s'"`(),;<>{}=]+/;

/** An address as Chrome reads it (`127.1`, `0x7f000001` and `//host` spelled out), with or without a scheme; null when it is none. */
function parse(address: string): URL | null {
  const a = address.trim();
  try {
    return new URL(/^https?:/i.test(a) ? a : `http://${a}`);
  } catch {
    return null; // a word that is no address
  }
}

/** The bare host: no brackets or final dot, an IPv4 address in its IPv6 form (`::ffff:7f00:1`) as plain IPv4. */
function bareHost(hostname: string): string {
  const h = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (!mapped) return h;
  const [hi, lo] = [Number.parseInt(mapped[1]!, 16), Number.parseInt(mapped[2]!, 16)];
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
}

/** Every loopback name and address, and `own`: the addresses of this computer's network cards (Tailscale included). */
const isThisComputer = (h: string, own: ReadonlySet<string>): boolean =>
  h === "localhost" || h.endsWith(".localhost") || ["0.0.0.0", "::", "::1"].includes(h) || (isIP(h) === 4 && h.startsWith("127.")) || own.has(h);

/** The laptop ports of the tunnels to other machines' dashboards (`<name>.localhost:<port>`). */
function tunnelPorts(): number[] {
  if (!existsSync(join(nodesDir(), "nodes.db"))) return [];
  const db = openNodesDb();
  try {
    return db.query<{ localPort: number }, []>("SELECT localPort FROM remotes").all().map((r) => r.localPort);
  } finally {
    db.close();
  }
}

/** The ports where a dashboard of the owner answers now, whatever the settings say. */
const livePorts = (): number[] => [...listDashboards().filter((d) => pidAlive(d.pid)).map((d) => d.port), ...tunnelPorts()];

/**
 * A test for "this address is the owner's dashboard": this computer on the port in the settings, on the port of any dashboard
 * running now (also after the setting changed) or on a tunnel's, or one of his `allowedHosts`. Reads the state once per test.
 */
function dashboardTest(): (address: string) => boolean {
  const config = loadConfigSync();
  const own = new Set(Object.values(networkInterfaces()).flat().map((n) => n?.address.toLowerCase() ?? ""));
  const named = managersSettings(config).settings.allowedHosts.flatMap((h) => parse(h) ?? []);
  let ports: Set<number> | undefined;
  const isPort = (port: number) => (ports ??= new Set([config.dashboardPort ?? DASHBOARD_PORT_DEFAULT, ...livePorts()])).has(port);
  return (address) => {
    const u = parse(address);
    if (!u) return false;
    const host = bareHost(u.hostname);
    if (isThisComputer(host, own)) return isPort(Number(u.port || (u.protocol === "https:" ? 443 : 80)));
    return named.some((a) => bareHost(a.hostname) === host && (a.port ? a.port === u.port : u.port === "" || isPort(Number(u.port))));
  };
}

/** True when `address` (a URL, or host, port and path) is the owner's dashboard. */
export const isDashboardAddress = (address: string): boolean => dashboardTest()(address);

/** True when code or a list of commands (`batch`, `eval`) names the dashboard's address as written. */
export const namesDashboard = (text: string): boolean => text.split(TEXT_SPLIT_RE).some(dashboardTest());

/**
 * True when the browser says its page is the dashboard now (`last`: where it was, when it cannot say). It costs a process, so
 * nothing is asked while no dashboard answers anywhere.
 */
export async function showsDashboard(id: string, last: string, deps: BrowserDeps): Promise<boolean> {
  return livePorts().length > 0 && isDashboardAddress((await pageState(id, deps)).url ?? last);
}

/**
 * True when this verb of an agent would act on or read the dashboard, because its page got there by itself, by a link, or was
 * handed over there. A verb that only reads asks the browser where it is first: a screenshot cannot be taken back.
 */
export async function onDashboard(rec: StoredSession, verb: string, readOnly: boolean, deps: BrowserDeps): Promise<boolean> {
  if (LEAVE_VERBS.includes(verb)) return false;
  const stored = isDashboardAddress(rec.url);
  if (!stored && (!readOnly || livePorts().length === 0)) return false;
  const url = (await pageState(rec.id, deps)).url ?? rec.url;
  if (!isDashboardAddress(url)) return false;
  if (!stored) updateSession(rec.id, (s) => void (s.url = url)); // so the next click is refused too
  return true;
}
