import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { Keep, KEPT_HIDDEN, onScreen } from "../src/web/components/keep.tsx";
import { WorkspaceComposer, type ComposerFill } from "../src/web/components/workspace.composer.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { forgetManagers } from "../src/web/lib/managers.list.shared.ts";
import { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { useStickToEnd } from "../src/web/lib/stick.bottom.use.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { useAttachments } from "../src/web/lib/workspace.attach.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { WorkspacePage } from "../src/web/pages/workspace.page.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// T-1774: leaving the chat for another page hides it instead of removing it.

const chat = {
  id: "c1", sessionId: "s-c1", cwd: "/work/shop", agent: "manager", mode: "chat", pinned: false, status: "waiting", pid: 1,
  name: "Shop chat", transcriptPath: null, conn: null, restarts: [], brainKey: "b-c1", createdAt: "2026-12-01T00:00:00.000Z",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const asked: string[] = [];
/** When true, nothing is answered any more: what is on the page then was held. */
let hang = false;

function answer(url: string): Promise<Response> {
  const path = url.split("?")[0]!;
  asked.push(path);
  if (hang) return new Promise(() => {});
  if (path === "/api/managers/c1") return Promise.resolve(json({ manager: chat, approvals: [], events: [{ type: "user", id: "u1", text: "Please ship the shop", at: chat.createdAt }], health: [], workers: [] }));
  if (path === "/api/managers") return Promise.resolve(json({ managers: [chat] }));
  if (path === "/api/workspace/roots") return Promise.resolve(json({ roots: [{ id: "/work/shop", name: "shop" }] }));
  if (path === "/api/session") return Promise.resolve(json({ token: "t", write: true }));
  return Promise.resolve(json({ error: `no fixture for ${path}` }, 404));
}

class QuietSocket { readyState = 0; send() {} close() {} addEventListener() {} removeEventListener() {} }
type Proto = Record<string, unknown>;
type Node = { nodeName: string; childNodes: Node[]; textContent: string; style?: Record<string, unknown>; getAttribute?: (k: string) => string | null } & Record<string, unknown>;

let restore = (): void => undefined;
let box: HTMLElement;
let root: Root;
const old = { fetch: globalThis.fetch, socket: globalThis.WebSocket, observer: globalThis.MutationObserver };
/** The page stub's own element methods, put back after: other files share the stub. */
const patched = ["getClientRects", "children", "querySelectorAll", "isConnected", "focus", "hidePopover", "closest"];
let own: (PropertyDescriptor | undefined)[] = [];
const elementProto = () => Object.getPrototypeOf(tinyBox()) as Proto;

beforeAll(() => {
  restore = installTinyDom();
  own = patched.map((k) => Object.getOwnPropertyDescriptor(elementProto(), k));
  Object.assign(window.location, { hostname: "localhost" });
  const proto = Object.getPrototypeOf(document.createElement("div")) as Proto;
  Object.assign(proto, { getClientRects: () => [], isConnected: true, focus: () => {}, hidePopover: () => {}, closest: () => null });
  Object.defineProperty(proto, "children", { configurable: true, get(this: { childNodes: { nodeType: number }[] }) { return this.childNodes.filter((c) => c.nodeType === 1); } });
  globalThis.MutationObserver = window.ResizeObserver as unknown as typeof MutationObserver;
  globalThis.fetch = ((input: string | URL | Request) => answer(String(input))) as typeof fetch;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
});
afterAll(async () => {
  await Bun.sleep(20);
  closeManagersSocket();
  globalThis.fetch = old.fetch;
  globalThis.WebSocket = old.socket;
  globalThis.MutationObserver = old.observer;
  patched.forEach((k, i) => { if (own[i]) Object.defineProperty(elementProto(), k, own[i]); else Reflect.deleteProperty(elementProto(), k); });
  restore();
});
beforeEach(() => {
  hang = false;
  asked.length = 0;
  forgetManagers();
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => {
  flushSync(() => root.unmount());
  resetStore();
  window.location.hash = "";
  await Bun.sleep(1);
});

const all = (match: (n: Node) => boolean, n: Node = box as unknown as Node): Node[] => [...(match(n) ? [n] : []), ...n.childNodes.flatMap((c) => all(match, c))];
const propsOf = <T,>(n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as T;
const settle = async () => { for (let i = 0; i < 6; i++) await Bun.sleep(2); flushSync(() => {}); };
const draw = async (node: ReactNode) => { flushSync(() => root.render(node)); await settle(); };
const kept = (id: string | null, children: ReactNode, max = 1) => <Keep id={id} max={max}>{children}</Keep>;

const log: string[] = [];
function Probe({ name }: { name: string }) {
  const [born] = useState(() => `${name}-${log.length}`);
  useEffect(() => { log.push(`on ${name}`); return () => { log.push(`off ${name}`); }; }, []);
  return <p data-probe={name}>{born}</p>;
}
const probe = (name: string) => all((n) => n.getAttribute?.("data-probe") === name)[0];
/** The box Keep draws round a page: React hides it, not its wrapper. */
const frameOf = (name: string) => all((n) => n.childNodes.includes(probe(name)!))[0]!;

describe("Keep", () => {
  beforeEach(() => { log.length = 0; });

  test("a hidden page keeps its node and state while its effects stop, and they run again when it shows", async () => {
    await draw(kept("a", <Probe name="a" />));
    const node = probe("a")!;
    const said = node.textContent;
    await draw(kept(null, null));
    expect(probe("a")).toBe(node);
    expect(frameOf("a").style!.display).toBe("none");
    expect(all((n) => n.getAttribute?.(KEPT_HIDDEN) === "")).toHaveLength(1);
    expect(log).toEqual(["on a", "off a"]);
    await draw(kept("a", <Probe name="a" />));
    expect(probe("a")).toBe(node);
    expect(node.textContent).toBe(said);
    expect(frameOf("a").style!.display).not.toBe("none");
    expect(log).toEqual(["on a", "off a", "on a"]);
  });

  test("max 0 keeps nothing; max 1 holds the last page only; the shown one stands first", async () => {
    await draw(kept("a", <Probe name="a" />, 0));
    await draw(kept(null, null, 0));
    expect(probe("a")).toBeUndefined();
    await draw(kept("a", <Probe name="a" />));
    await draw(kept("b", <Probe name="b" />));
    expect(probe("a")).toBeUndefined();
    await draw(kept("a", <Probe name="a" />, 2));
    expect(all((n) => !!n.getAttribute?.("data-probe")).map((n) => n.getAttribute!("data-probe"))).toEqual(["a", "b"]);
  });

  test("hiding closes an open dialog and pauses media; a later show tells hashchange listeners", async () => {
    const done: string[] = [];
    const proto = Object.getPrototypeOf(tinyBox()) as Proto;
    proto.querySelectorAll = (q: string) => (q === "dialog[open]" ? [{ close: () => done.push("close") }] : q === "video, audio" ? [{ pause: () => done.push("pause") }] : []);
    const sent = spyOn(globalThis, "dispatchEvent");
    const hashchanges = () => sent.mock.calls.filter(([e]) => (e as Event).type === "hashchange").length;
    try {
      await draw(kept("a", <Probe name="a" />));
      expect(hashchanges()).toBe(0);
      const inner = all((n) => n.childNodes.includes(probe("a")!))[0]!;
      propsOf<{ onPlayCapture: (e: object) => void }>(inner).onPlayCapture({ target: { pause: () => done.push("pause portal") } });
      await draw(kept(null, null));
      expect(done).toEqual(["close", "pause", "pause portal"]);
      await draw(kept("a", <Probe name="a" />));
      expect(hashchanges()).toBe(1);
    } finally { sent.mockRestore(); proto.querySelectorAll = () => []; }
  });

  test("a scroll box the browser reset gets its place back; one already placed stays", async () => {
    await draw(kept("a", <Probe name="a" />));
    const inner = all((n) => n.childNodes.includes(probe("a")!))[0]!;
    const lost = { scrollTop: 120, scrollLeft: 0, isConnected: true }, placed = { ...lost };
    const { onScrollCapture } = propsOf<{ onScrollCapture: (e: object) => void }>(inner);
    onScrollCapture({ target: lost });
    onScrollCapture({ target: placed });
    await draw(kept(null, null));
    lost.scrollTop = 0;
    placed.scrollTop = 300;
    await draw(kept("a", <Probe name="a" />));
    expect(lost.scrollTop).toBe(120);
    expect(placed.scrollTop).toBe(300);
  });

  test("an element inside a hidden page is not on screen", () => {
    expect(onScreen(null)).toBe(false);
    expect(onScreen({ closest: () => null } as unknown as Element)).toBe(true);
    expect(onScreen({ closest: (q: string) => (q === `[${KEPT_HIDDEN}]` ? {} : null) } as unknown as Element)).toBe(false);
  });
});

describe("the chat page, left and come back to", () => {
  test("content is there before anything is answered, in the same composer, with nothing asked or subscribed while hidden", async () => {
    window.location.hash = "#/workspace?root=%2Fwork%2Fshop&chat=c1";
    const page = <WorkspacePage params={new URLSearchParams("root=/work/shop&chat=c1")} />;
    const subscribed = spyOn(ManagersSocket.prototype, "subscribe"), dropped = spyOn(ManagersSocket.prototype, "unsubscribe");
    try {
      await draw(kept("/workspace", page));
      const composer = () => all((n) => n.getAttribute?.("id") === "workspace-composer")[0]!;
      const node = composer();
      expect(node).toBeDefined();
      expect(box.textContent).toContain("Please ship the shop");
      await draw(kept(null, null));
      expect(dropped.mock.calls.length).toBe(subscribed.mock.calls.length);
      const before = asked.length;
      await Bun.sleep(50);
      expect(asked.length).toBe(before);
      hang = true;
      flushSync(() => root.render(kept("/workspace", page)));
      expect(composer()).toBe(node);
      expect(box.textContent).toContain("Please ship the shop");
      expect(all((n) => n.getAttribute?.("data-slot") === "skeleton")).toEqual([]);
      await settle();
      expect(subscribed.mock.calls.length).toBe(dropped.mock.calls.length + 1);
    } finally { subscribed.mockRestore(); dropped.mockRestore(); }
  });
});

describe("effects that run again when a page shows", () => {
  test("a fill already applied does not overwrite what he typed since", async () => {
    const meta = EMPTY_META;
    function Box({ fill }: { fill: ComposerFill }) {
      const attach = useAttachments("/work/shop");
      return <WorkspaceComposer draftKey="keep-fill" working={false} onSend={() => {}} onStop={() => {}} onNewChat={() => {}} meta={meta} attach={attach} fill={fill} placeholder="Write" />;
    }
    const page = <Box fill={{ text: "a starter", n: 1 }} />;
    const field = () => propsOf<{ value: string; onChange: (e: object) => void }>(all((n) => n.nodeName === "TEXTAREA")[0]!);
    await draw(kept("a", page));
    await Bun.sleep(30); // past the frame in which the composer moves its cursor to the end of the fill
    expect(field().value).toBe("a starter");
    const target = { value: "half a sentence", selectionStart: 15, selectionEnd: 15 };
    flushSync(() => field().onChange({ target, currentTarget: target }));
    await draw(kept(null, null));
    await draw(kept("a", page));
    expect(field().value).toBe("half a sentence");
  });

  test("the followed view observes its box again, so it keeps following", async () => {
    let observed = 0, live = 0;
    const real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { private on = false; observe() { if (!this.on) live++; this.on = true; observed++; } unobserve() {} disconnect() { if (this.on) live--; this.on = false; } };
    function Log() {
      const scroll = useStickToEnd();
      return <div ref={scroll.ref}><ul /></div>;
    }
    try {
      await draw(kept("a", <Log />));
      expect(live).toBe(1);
      await draw(kept(null, null));
      expect(live).toBe(0);
      const before = observed;
      await draw(kept("a", <Log />));
      expect(live).toBe(1);
      expect(observed).toBeGreaterThan(before);
    } finally { globalThis.ResizeObserver = real; }
  });

  test("an attached picture has a live preview again after its page was hidden", async () => {
    let n = 0;
    const freed: string[] = [];
    const made = spyOn(URL, "createObjectURL").mockImplementation(() => `blob:${++n}`);
    const revoked = spyOn(URL, "revokeObjectURL").mockImplementation((u) => { freed.push(u); });
    let attach!: ReturnType<typeof useAttachments>;
    function Box() { attach = useAttachments("/work/shop"); return <ul>{attach.items.map((a) => <li key={a.key}>{a.preview}</li>)}</ul>; }
    try {
      await draw(kept("a", <Box />));
      flushSync(() => { attach.add([new File(["x"], "shot.png", { type: "image/png" })]); });
      await settle();
      expect(box.textContent).toBe("blob:1");
      await draw(kept(null, null));
      expect(freed).toEqual(["blob:1"]);
      await draw(kept("a", <Box />));
      expect(box.textContent).toBe("blob:2");
      expect(freed).not.toContain("blob:2");
    } finally {
      // Its upload is never answered: left alone it tries again after this file has taken the page stub away.
      flushSync(() => attach?.clear());
      made.mockRestore(); revoked.mockRestore();
    }
  });
});
