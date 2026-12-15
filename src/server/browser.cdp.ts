// A read-only CDP watcher for one browser session: popups (Target.targetCreated with an opener) and JS dialogs
// (Page.javascriptDialogOpening/Closed on every attached page). It never activates a target (that breaks the stream)
// and never answers a dialog (that goes through agent-browser). The browser WS URL stays inside this file's caller:
// it is not logged and the errors name the session id only.

/** The kinds of JS dialog the watcher reports. */
export type DialogKind = "alert" | "confirm" | "prompt" | "beforeunload";
export type CdpDialog = { kind: DialogKind; message: string; defaultPrompt?: string };
export interface CdpEvents {
  popup(targetId: string, openerId: string): void;
  dialog(d: CdpDialog): void;
  dialogClosed(): void;
  error(e: Error): void;
}

/** One CDP message above this many bytes ends the watch (a page cannot make us buffer without limit). */
export const CDP_MAX_MESSAGE_BYTES = 1_000_000;
/** Page targets attached at once; more are left unwatched. */
export const CDP_MAX_ATTACHED = 64;
/** A dialog message or default prompt is cut to this many characters. */
export const CDP_MAX_DIALOG_CHARS = 2_000;
const DIALOG_KINDS: readonly string[] = ["alert", "confirm", "prompt", "beforeunload"];
const LOCAL_CDP_URL = /^ws:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?\/[\w./-]*$/;

/** True for a browser WS URL on this machine only (the one `get cdp-url` returns). */
export const isLocalCdpUrl = (u: string): boolean => LOCAL_CDP_URL.test(u);

type Msg = { id?: number; method?: string; params?: Record<string, any>; result?: Record<string, any>; sessionId?: string };

/** Watches the browser at `wsUrl` for session `id`; `close()` stops it and nothing is reported after that. */
export function watchCdp(id: string, wsUrl: string, on: CdpEvents): { close(): void } {
  let closed = false;
  let ready = false; // targets announced before the discover answer are the existing pages, not popups
  let nextId = 1;
  const sessionOf = new Map<string, string>(); // targetId -> sessionId
  const attaching = new Map<number, string>(); // request id -> targetId
  let discoverId = 0;
  let ws: WebSocket | null = null;
  const fail = (why: string) => {
    if (closed) return;
    closed = true;
    ws?.close();
    on.error(new Error(`cdp watcher of ${id}: ${why}`));
  };
  const send = (method: string, params: object = {}, sessionId?: string): number => {
    const mid = nextId++;
    ws?.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
    return mid;
  };

  if (!isLocalCdpUrl(wsUrl)) {
    queueMicrotask(() => fail("the browser address is not a local ws:// url"));
    return { close() { closed = true; } };
  }

  const onCreated = (info: Record<string, any>) => {
    if (info.type !== "page" || typeof info.targetId !== "string") return;
    const t = info.targetId as string;
    if (ready && typeof info.openerId === "string" && info.openerId) on.popup(t, info.openerId);
    if (sessionOf.size + attaching.size >= CDP_MAX_ATTACHED || sessionOf.has(t)) return;
    attaching.set(send("Target.attachToTarget", { targetId: t, flatten: true }), t);
  };

  const onDialog = (p: Record<string, any>) => {
    if (typeof p.type !== "string" || !DIALOG_KINDS.includes(p.type)) return;
    const cut = (v: unknown) => (typeof v === "string" ? v.slice(0, CDP_MAX_DIALOG_CHARS) : "");
    const d: CdpDialog = { kind: p.type as DialogKind, message: cut(p.message) };
    if (p.type === "prompt") d.defaultPrompt = cut(p.defaultPrompt);
    on.dialog(d);
  };

  const handle = (m: Msg) => {
    if (m.id !== undefined) {
      const t = attaching.get(m.id);
      if (t !== undefined) {
        attaching.delete(m.id);
        const sid = m.result?.sessionId;
        if (typeof sid === "string") {
          sessionOf.set(t, sid);
          send("Page.enable", {}, sid);
        }
      } else if (m.id === discoverId) ready = true;
      return;
    }
    const p = m.params ?? {};
    if (m.method === "Target.targetCreated") onCreated(p.targetInfo ?? {});
    else if (m.method === "Target.targetDestroyed") sessionOf.delete(String(p.targetId));
    else if (m.method === "Page.javascriptDialogOpening" && m.sessionId) onDialog(p);
    else if (m.method === "Page.javascriptDialogClosed" && m.sessionId) on.dialogClosed();
  };

  try {
    ws = new WebSocket(wsUrl);
  } catch {
    queueMicrotask(() => fail("could not open the connection"));
    return { close() { closed = true; } };
  }
  ws.onopen = () => {
    discoverId = send("Target.setDiscoverTargets", { discover: true });
  };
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
  ws.onerror = () => fail("the connection failed");
  ws.onclose = () => fail("the connection closed");

  return {
    close() {
      if (closed) return;
      closed = true;
      ws?.close();
    },
  };
}
