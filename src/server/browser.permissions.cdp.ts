import { ASK_MESSAGE_MAX, RELEASE_RE } from "../browser/browser.ask.script.ts";
import type { PermissionName } from "../browser/browser.permissions.text.ts";
import { CDP_CALL_TIMEOUT_MS, CDP_MAX_ATTACHED, CDP_MAX_MESSAGE_BYTES, isLocalCdpUrl } from "./browser.cdp.ts";

// One CDP connection per browser for its site permissions: it hears the page script's messages (browser.ask.script.ts)
// and sets permissions. Chrome drops every permission set over a connection when that connection ends, so nothing stays
// allowed without the dashboard. The browser's address is never logged; errors name the session only.

/** Chrome's own words for a permission: "prompt" means the site has to ask. */
export type ChromeSetting = "granted" | "denied" | "prompt";

export interface PermissionEvents {
  /** The page script of `page` (a CDP target id) sent this text; `url` is what Chrome says the tab shows. `release` lets a request it holds go on. */
  message(page: string, url: string, text: string, release: (go: string, key: string) => void): void;
  /** The tab went to another document, or closed. */
  left(page: string): void;
  error(e: Error): void;
}

export interface PermissionLink {
  set(origin: string, name: PermissionName, setting: ChromeSetting): Promise<void>;
  /** Starts to listen in every tab; permissions set before this are in place before any page can ask. */
  listen(): void;
  /** The hosts (with port) of every tab and embedded page right now, asked from Chrome, and of those left in the last RECENT_MS. */
  hosts(): Promise<string[]>;
  close(): void;
}

/** A page that acts and leaves at once still counts as shown for this long. */
export const RECENT_MS = 10_000;
/** The host of an address, "" when it has none. */
const hostIn = (url: unknown): string => {
  try {
    return new URL(String(url)).host;
  } catch {
    return ""; // about:blank, an empty address
  }
};
type FrameTree = { frame?: { url?: string }; childFrames?: FrameTree[] };
const treeHosts = (t: FrameTree | undefined): string[] => (t ? [hostIn(t.frame?.url), ...(t.childFrames ?? []).flatMap(treeHosts)] : []);

type Msg = { id?: number; method?: string; params?: Record<string, any>; result?: Record<string, any>; error?: { message?: string }; sessionId?: string };
/** Tabs that never hold a site (Chrome's own pages). */
const OWN_PAGE_RE = /^(chrome|devtools|chrome-extension):/;

/** Connects to the browser of session `id`; resolves once it can take commands. */
export function linkPermissions(id: string, wsUrl: string, binding: string, on: PermissionEvents): Promise<PermissionLink> {
  if (!isLocalCdpUrl(wsUrl)) return Promise.reject(new Error(`permissions of ${id}: the browser address is not a local ws:// url`));
  const ws = new WebSocket(wsUrl);
  let closed = false;
  let nextId = 1;
  const calls = new Map<number, { done(m: Msg): void; timer: ReturnType<typeof setTimeout> }>();
  /** CDP session -> the tab it belongs to; an embedded site has its own session and the tab of its page. */
  const pages = new Map<string, string>();
  /** The CDP sessions of the tabs themselves, not of what they embed. */
  const tops = new Set<string>();
  /** What each tab or frame shows, and when each host was last left. */
  const showing = new Map<string, string>();
  const leftAt = new Map<string, number>();
  const shows = (key: string, url: unknown) => {
    const before = showing.get(key);
    const host = hostIn(url);
    if (before && before !== host) leftAt.set(before, Date.now());
    if (host) showing.set(key, host);
    else showing.delete(key);
  };
  const attached = new Set<string>();

  const end = (why: string) => {
    if (closed) return;
    closed = true;
    ws.close();
    for (const c of [...calls.values()]) c.done({ error: { message: why } });
  };
  const fail = (why: string) => {
    if (closed) return;
    end(why);
    on.error(new Error(`permissions of ${id}: ${why}`));
  };
  const call = (method: string, params: object = {}, sessionId?: string): Promise<Record<string, any>> =>
    new Promise((resolve, reject) => {
      if (closed) return reject(new Error(`${method} in ${id}: the connection ended`));
      const mid = nextId++;
      const timer = setTimeout(() => calls.get(mid)?.done({ error: { message: `no answer in ${CDP_CALL_TIMEOUT_MS} ms` } }), CDP_CALL_TIMEOUT_MS);
      calls.set(mid, {
        timer,
        done(m) {
          clearTimeout(timer);
          calls.delete(mid);
          if (m.error) reject(new Error(`${method} in ${id}: ${String(m.error.message ?? "failed").slice(0, 200)}`));
          else resolve(m.result ?? {});
        },
      });
      ws.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  /** A tab or frame may close while it is set up; its end is reported by Chrome, so a failed command here is not an error of the link. */
  const quietly = (p: Promise<unknown>) => void p.catch((e: Error) => closed || console.warn(`dashboard: browser ${id}: site permissions: ${e.message}`));

  async function arm(sid: string, page: string, top: boolean) {
    pages.set(sid, page);
    if (top) tops.add(sid);
    await call("Page.enable", {}, sid);
    await call("Runtime.addBinding", { name: binding }, sid);
    await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sid);
  }

  async function attach(info: Record<string, any>) {
    const page = info.targetId as string;
    if (info.type !== "page" || attached.has(page) || attached.size >= CDP_MAX_ATTACHED || OWN_PAGE_RE.test(String(info.url))) return;
    attached.add(page);
    const { sessionId } = await call("Target.attachToTarget", { targetId: page, flatten: true });
    await arm(String(sessionId), page, true);
  }

  async function heard(page: string, text: string, sid: string, contextId: unknown) {
    const { targetInfo } = await call("Target.getTargetInfo", { targetId: page });
    const release = (go: string, key: string) => {
      if (RELEASE_RE.test(go) && RELEASE_RE.test(key)) quietly(call("Runtime.evaluate", { expression: `window.${go}?.("${key}")`, contextId }, sid));
    };
    if (!closed) on.message(page, String(targetInfo?.url ?? ""), text, release);
  }

  async function hosts(): Promise<string[]> {
    const [{ targetInfos = [] }, ...trees] = await Promise.all([
      call("Target.getTargets"),
      // A frame that closes meanwhile has no tree; its tab is still in the list of targets.
      ...[...pages.keys()].map((sid) => call("Page.getFrameTree", {}, sid).catch((): Record<string, any> => ({}))),
    ]);
    const recent = [...leftAt].filter(([, at]) => Date.now() - at < RECENT_MS).map(([host]) => host);
    return [...targetInfos.map((t: { url?: string }) => hostIn(t.url)), ...trees.flatMap((t) => treeHosts(t.frameTree)), ...recent].filter(Boolean);
  }

  function handle(m: Msg) {
    if (m.id !== undefined) return calls.get(m.id)?.done(m);
    const p = m.params ?? {};
    if (m.method === "Target.targetCreated" || m.method === "Target.targetInfoChanged") {
      shows(`tab ${p.targetInfo?.targetId}`, p.targetInfo?.url);
      return quietly(attach(p.targetInfo ?? {}));
    }
    if (m.method === "Target.targetDestroyed") shows(`tab ${p.targetId}`, "");
    if (m.method === "Target.targetDestroyed") return void (attached.delete(String(p.targetId)) && on.left(String(p.targetId)));
    const page = m.sessionId === undefined ? undefined : pages.get(m.sessionId);
    if (page === undefined) return;
    if (m.method === "Target.attachedToTarget" && p.targetInfo?.type === "iframe") return quietly(arm(String(p.sessionId), page, false));
    if (m.method === "Target.detachedFromTarget") return void pages.delete(String(p.sessionId));
    if (m.method === "Page.frameDetached") return shows(`frame ${p.frameId}`, "");
    if (m.method === "Page.frameNavigated") {
      shows(`frame ${p.frame?.id}`, p.frame?.url);
      // Without Runtime.enable (its console traffic is not ours to read) a new document does not get the binding by itself.
      quietly(call("Runtime.addBinding", { name: binding }, m.sessionId));
      return tops.has(m.sessionId!) && !p.frame?.parentId ? on.left(page) : undefined;
    }
    if (m.method === "Runtime.bindingCalled" && p.name === binding && typeof p.payload === "string" && p.payload.length <= ASK_MESSAGE_MAX) quietly(heard(page, p.payload, m.sessionId!, p.executionContextId));
  }

  ws.onmessage = (ev) => {
    if (closed) return;
    const raw = typeof ev.data === "string" ? ev.data : "";
    if (raw.length > CDP_MAX_MESSAGE_BYTES) return fail("a message was over the size cap");
    let m: Msg;
    try {
      m = JSON.parse(raw) as Msg;
    } catch {
      return fail("a message was not JSON");
    }
    handle(m);
  };
  return new Promise((resolve, reject) => {
    ws.onclose = ws.onerror = () => {
      reject(new Error(`permissions of ${id}: the connection failed`));
      fail("the connection closed");
    };
    ws.onopen = () =>
      resolve({
        set: async (origin, name, setting) => void (await call("Browser.setPermission", { origin, permission: { name }, setting })),
        listen: () => quietly(call("Target.setDiscoverTargets", { discover: true })),
        hosts,
        close: () => end("closed"),
      });
  });
}
