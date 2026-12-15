// Tab control of one browser session through agent-browser: follow a popup, switch/open/close a tab, find the CDP address.
// Never Target.activateTarget: it breaks the stream; `tab tN` switches it without a reconnect.
import type { Runner } from "../browser/browser.runner.ts";
import { isLocalCdpUrl } from "./browser.cdp.ts";

const TAB_ID = /^t\d+$/;
/** A popup is in `tab list` at once; these retries only cover a listing that raced its creation. */
export const POPUP_LOOKUP_TRIES = 3;
export const POPUP_LOOKUP_DELAY_MS = 100;
const MAX_ERROR_CHARS = 200;

export type TabAction = "switch" | "new" | "close";

/** The first line of a failed call, cut short (no paths: they are replaced). */
function why(r: { out: string; err: string }): string {
  const line = (r.err.trim() || r.out.trim() || "no output").split("\n")[0] ?? "";
  return line.replace(/(^|[\s("'=])\/[^\s"')]+/g, "$1<path>").slice(0, MAX_ERROR_CHARS);
}

/** The pages of `tab list --json` as `{tabId, targetId}`, or null when the call failed or the answer is not a list. */
async function listTabs(run: Runner, id: string): Promise<{ tabId: string; targetId: string }[] | null> {
  const r = await run(["--session", id, "tab", "list", "--json"]);
  if (r.code !== 0) return null;
  try {
    const raw = (JSON.parse(r.out) as { data?: { tabs?: unknown } }).data?.tabs;
    if (!Array.isArray(raw)) return null;
    return raw
      .filter((t): t is { tabId: string; targetId: string } => typeof t?.tabId === "string" && TAB_ID.test(t.tabId) && typeof t.targetId === "string")
      .map((t) => ({ tabId: t.tabId, targetId: t.targetId }));
  } catch {
    return null; // not JSON: treated as no list, the caller decides
  }
}

/** Switches to the tab of CDP target `targetId` (a popup); returns its tN, or null when it is not listed or the switch failed. */
export async function followPopup(run: Runner, id: string, targetId: string): Promise<string | null> {
  for (let i = 0; i < POPUP_LOOKUP_TRIES; i++) {
    const tab = (await listTabs(run, id))?.find((t) => t.targetId === targetId);
    if (tab) return (await run(["--session", id, "tab", tab.tabId])).code === 0 ? tab.tabId : null;
    if (i < POPUP_LOOKUP_TRIES - 1) await Bun.sleep(POPUP_LOOKUP_DELAY_MS);
  }
  return null;
}

/** One tab action; `tab` (tN) is needed for switch and optional for close (the current tab). Never throws. */
export async function tabAction(run: Runner, id: string, action: TabAction, tab?: string): Promise<{ ok: boolean; error?: string }> {
  if (tab !== undefined && !TAB_ID.test(tab)) return { ok: false, error: "tab must look like t1" };
  if (action === "switch" && tab === undefined) return { ok: false, error: "switch needs a tab" };
  const args = action === "switch" ? [tab!] : action === "new" ? ["new"] : tab ? ["close", tab] : ["close"];
  try {
    const r = await run(["--session", id, "tab", ...args]);
    return r.code === 0 ? { ok: true } : { ok: false, error: why(r) };
  } catch {
    return { ok: false, error: `tab ${action} could not run agent-browser` }; // the cause may hold paths
  }
}

/** The browser-level CDP WebSocket of the session; throws unless it is a loopback ws:// address. The URL is not in the message. */
export async function cdpUrlOf(run: Runner, id: string): Promise<string> {
  const r = await run(["--session", id, "get", "cdp-url"]);
  if (r.code !== 0) throw new Error(`agent-browser get cdp-url for ${id} failed: ${why(r)}`);
  const url = r.out.trim().split("\n").pop()?.trim() ?? "";
  if (!isLocalCdpUrl(url)) throw new Error(`agent-browser get cdp-url for ${id} gave an address that is not local ws://`);
  return url;
}
