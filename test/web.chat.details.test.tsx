import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { SWITCH_POLL_MS } from "../src/web/lib/handoff.use.ts";
import { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ChatsList, type ChatsView } from "../src/web/components/workspace.chats.list.tsx";
import { ChatDetails } from "../src/web/components/workspace.chat.details.tsx";
import { LazyChatDetails } from "../src/web/components/workspace.chat.details.lazy.ts";
import { ChatMenuItems } from "../src/web/components/workspace.chat.menu.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { forgetManagers } from "../src/web/lib/managers.list.shared.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { ruleOf } from "../src/web/lib/view.tab.allow.ts";
import { heldName } from "../src/web/lib/workspace.dock.read.ts";
import { CentralPage } from "../src/web/pages/central.page.tsx";
import { WorkspacePage } from "../src/web/pages/workspace.page.tsx";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1053: "Chat details", opened from the one chat menu, holds what only the old manager page had.

const record = (id: string, over: Record<string, unknown> = {}) => ({
  id, sessionId: `s-${id}`, cwd: "/work/shop", agent: "manager", mode: "chat", pinned: false, status: "waiting", pid: 1,
  name: "Shop chat", transcriptPath: null, conn: null, restarts: [],brainKey: `b-${id}`, createdAt: "2026-12-01T00:00:00.000Z", ...over,
});

/** What the server answers with; a test changes it before it draws. */
let server: {
  chat: Record<string, unknown>;
  /** "down": every read but the chat's own fails; "empty": they answer with nothing. */
  reads: "full" | "empty" | "down";
  chatDown: boolean;
  switchRefused: boolean;
  asked: string[];
  /** While set, the chat's own read waits for it. */
  wait?: Promise<void>;
};
const fresh = (): typeof server => ({ chat: record("c1"), reads: "full", chatDown: false, switchRefused: false, asked: [] });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const brain = { sections: { goal: [{ id: "g", text: "Ship the shop" }], tasks: [], decisions: [] } };

function answer(url: string, method: string): Response {
  const path = url.split("?")[0]!;
  server.asked.push(`${method} ${path}`);
  const id = server.chat.id as string;
  if (path === `/api/managers/${id}`) {
    if (method === "DELETE") return json({ forgotten: true });
    return server.chatDown ? json({ error: "host is down" }, 500) : json({ manager: server.chat, approvals: [], events: [], health: [], workers: [] });
  }
  if (path === "/api/session") return json({ token: "t", write: true });
  if (path.endsWith("/mode")) {
    if (server.switchRefused) return json({ error: "It is working." }, 409);
    server.chat = { ...server.chat, mode: server.chat.mode === "chat" ? "terminal" : "chat" };
    return json({});
  }
  if (path.endsWith("/checkpoint")) return json({ queued: true });
  if (method !== "GET") return json({});
  if (server.reads === "down") return json({ error: "no answer" }, 500);
  const full = server.reads === "full";
  if (path === "/api/divisions") return json({ items: [] });
  if (path === `/api/brain/b-${id}`) return json(full ? brain : { sections: { goal: [], tasks: [], decisions: [] } });
  if (path === `/api/brain/b-${id}/history`) return json({ items: [] });
  if (path === "/api/decisions") return json({ items: full ? [{ id: "d1", ts: "2026-12-20T10:00:00.000Z", at: "2026-12-20T10:00:00.000Z", decision: "granted", worker: "coder", summary: "Use one menu" }] : [], total: 0 });
  if (path === "/api/approvals/history") return json({ items: [] });
  if (path === `/api/sessions/${id}`) return json({ error: "not found" }, 404);
  return json({ error: `no fixture for ${path}` }, 404);
}

class QuietSocket { readyState = 0; send() {} close() {} addEventListener() {} removeEventListener() {} }

let restore = (): void => undefined;
let box: HTMLElement;
let root: Root;
const old = { fetch: globalThis.fetch, socket: globalThis.WebSocket, observer: globalThis.MutationObserver };
let opener: { isConnected: boolean; focus: () => void };
let focused = 0;

beforeAll(async () => {
  restore = installTinyDom();
  Object.assign(window.location, { hostname: "localhost" });
  const proto = Object.getPrototypeOf(document.createElement("dialog")) as Record<string, unknown>;
  proto.showModal = function (this: { open: boolean }) { this.open = true; };
  proto.close = function (this: { open: boolean }) { this.open = false; };
  proto.focus = () => {};
  proto.hidePopover = () => {};
  proto.closest = () => null;
  // What the pages' strips and subtitle bar ask of a browser: there is no layout, so nothing is seen and nothing moves.
  proto.getClientRects = () => [];
  Object.defineProperty(proto, "children", { configurable: true, get(this: { childNodes: { nodeType: number }[] }) { return this.childNodes.filter((c) => c.nodeType === 1); } });
  globalThis.MutationObserver = window.ResizeObserver as unknown as typeof MutationObserver;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).split("?")[0] === `/api/managers/${server.chat.id as string}`) await server.wait;
    return answer(String(input), init?.method ?? "GET");
  }) as typeof fetch;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
  await LazyChatDetails.preload();
});
afterAll(async () => {
  await Bun.sleep(20);
  closeManagersSocket();
  globalThis.fetch = old.fetch;
  globalThis.WebSocket = old.socket;
  globalThis.MutationObserver = old.observer;
  for (const k of ["getClientRects", "children"]) Reflect.deleteProperty(Object.getPrototypeOf(tinyBox()) as object, k);
  restore();
});
beforeEach(() => {
  server = fresh();
  forgetManagers(); // the list another test just read is not this one's
  focused = 0;
  opener = { isConnected: true, focus: () => { focused++; } };
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => {
  flushSync(() => root.unmount());
  resetStore();
  window.location.hash = "";
  await Bun.sleep(1);
});

type Node = { childNodes: Node[]; textContent: string; getAttribute?: (k: string) => string | null; nodeName: string } & Record<string, unknown>;
const all = (match: (n: Node) => boolean, n: Node = box as unknown as Node): Node[] => [...(match(n) ? [n] : []), ...n.childNodes.flatMap((c) => all(match, c))];
const named = (name: string) => all((n) => n.nodeName === name);
const section = (title: string) => all((n) => n.getAttribute?.("data-section") === title)[0]!;
const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as Record<string, (e: object) => void>;
const settle = async () => { for (let i = 0; i < 6; i++) await Bun.sleep(2); flushSync(() => {}); };
const draw = async (node: ReactNode) => { flushSync(() => root.render(node)); await settle(); };
const tap = async (text: string) => { flushSync(() => press(box, text)); await settle(); };
const unfold = async (title: string) => { flushSync(() => propsOf(section(title)).onToggle!({ currentTarget: { open: true } })); await settle(); return section(title).textContent; };
/** Central has other dialogs; this one is named by its title. */
const panel = () => named("DIALOG").find((d) => d.textContent.startsWith("Chat details"))!;
const escape = async () => { flushSync(() => propsOf(panel()).onCancel!({ preventDefault() {}, stopPropagation() {} })); await settle(); };
const text = () => box.textContent!;
const dialog = (onClose = () => {}, onForgot?: () => void) => <ChatDetails id={server.chat.id as string} onClose={onClose} onForgot={onForgot} />;
const reads = (path: string) => server.asked.filter((a) => a === `GET ${path}`).length;

describe("Chat details", () => {
  test("every section, in order, with the chat's data; a closed section reads nothing until opened", async () => {
    await draw(dialog());
    expect(all((n) => !!n.getAttribute?.("data-section")).map((n) => n.getAttribute!("data-section"))).toEqual(["Overview", "Team and defaults", "Permissions", "Timeline", "Memory", "Where it runs"]);
    expect(section("Overview").textContent).toContain("Copy resume command");
    expect(section("Team and defaults").textContent).toContain("Opens first for this project");
    expect(section("Where it runs").textContent).toContain("Return to terminal");
    expect(text()).toContain("Take off the list, keep the conversation");
    expect(named("A").map((a) => a.getAttribute!("href"))).toContain("#/managers/c1");
    expect(server.asked.filter((a) => /brain|decisions|authority|policy/.test(a))).toEqual([]);
    expect(await unfold("Permissions")).toContain("Change in Protection settings");
    expect(await unfold("Timeline")).toContain("Use one menu");
    expect(await unfold("Memory")).toContain("Ship the shop");
    await tap(" Checkpoint now");
    expect(server.asked).toContain("POST /api/managers/c1/checkpoint");
    expect(text()).toContain("Queued");
  });

  test("reopening draws what it showed at once; changes and working wait for this read; a reload keeps none", async () => {
    server.chat = record("k1", { status: "working" });
    await draw(dialog());
    const working = section("Where it runs").textContent;
    await draw(null);
    let release = () => {};
    server.wait = new Promise<void>((done) => { release = done; });
    flushSync(() => root.render(dialog()));
    const lock = () => named("FIELDSET")[0]!.getAttribute!("disabled");
    expect(section("Overview").textContent).toContain("Copy resume command");
    expect(section("Where it runs").textContent).not.toBe(working);
    expect(text()).toContain("Take off the list, keep the conversation");
    expect(lock()).not.toBeNull();
    release();
    await settle();
    expect(lock()).toBeNull();
    expect(section("Where it runs").textContent).toBe(working);
    expect(ruleOf(heldName("card:chat.details", "k1")) ?? "never").toBe("never");
  });

  test("a section with nothing says so", async () => {
    server.chat = record("c2");
    server.reads = "empty";
    await draw(dialog());
    expect(await unfold("Timeline")).toContain("No activity yet.");
    const memory = await unfold("Memory");
    for (const s of ["No goal yet.", "No open tasks.", "No decisions yet."]) expect(memory).toContain(s);
  });

  test("a chat without a project brain says so", async () => {
    server.chat = record("c3", { brainKey: undefined, cwd: "" });
    await draw(dialog());
    expect(await unfold("Memory")).toContain("No brain for this project yet.");
  });

  test("a section that cannot load says so, and the others stand", async () => {
    server.chat = record("c4");
    server.reads = "down";
    await draw(dialog());
    expect(await unfold("Permissions")).toContain("Couldn't load the protection");
    expect(await unfold("Timeline")).toContain("Couldn't load decisions");
    expect(await unfold("Memory")).toContain("Couldn't load the brain.");
    expect(section("Overview").textContent).toContain("Copy resume command");
  });

  test("when the chat cannot be read it says why, keeps the old link and tries again", async () => {
    server.chatDown = true;
    await draw(dialog());
    expect(text()).toContain("Couldn't load the chat details. host is down");
    expect(text()).toContain("Open technical view");
    server.chatDown = false;
    await tap("Try again");
    expect(section("Overview")).toBeDefined();
  });

  test("a refused switch asks, then offers Switch anyway", async () => {
    server.switchRefused = true;
    await draw(dialog());
    await tap("Return to terminal");
    expect(text()).toContain("It is working.");
    expect(text()).toContain("Switch anyway");
  });

  test("a switch that succeeds shows the resume command, with no status frame", async () => {
    server.chat = record("s1");
    await draw(dialog());
    await tap("Return to terminal");
    expect(server.asked).toContain("POST /api/managers/s1/mode");
    const resume = named("DIALOG").find((d) => d.textContent.startsWith("Now in your terminal"))!;
    expect(resume.open).toBe(true); // its words are in the page while it is closed, too
    expect(resume.textContent).toContain("claude --resume s-s1");
    expect(section("Where it runs").textContent).toContain("Continue in web");
  });

  test("the resume dialog and the waiting line speak Indonesian", async () => {
    setCurrentLang("id");
    try {
      server.chat = record("s2");
      await draw(dialog());
      await tap("Kembali ke terminal");
      for (const s of ["Sekarang di terminal Anda", "Salin perintah", "Tutup"]) expect(text()).toContain(s);
    } finally { setCurrentLang("en"); }
  });

  const busyInTerminal = (id: string) => record(id, { mode: "terminal", status: "working" });
  const posted = (id: string) => server.asked.includes(`POST /api/managers/${id}/mode`);
  const poll = async () => { await Bun.sleep(SWITCH_POLL_MS + 100); await settle(); };
  const startWait = async () => { await draw(dialog()); await tap("Continue in web"); await tap("Wait and continue"); };
  const close = () => draw(null);

  test("a waiting switch outlives the dialog and runs when the turn ends", async () => {
    server.chat = busyInTerminal("w1");
    await startWait();
    await close();
    expect(posted("w1")).toBe(false);
    server.chat = { ...server.chat, status: "waiting" };
    await poll();
    expect(posted("w1")).toBe(true);
  });

  test("reopening shows the wait, and it can be stopped there", async () => {
    server.chat = busyInTerminal("w2");
    await startWait();
    await close();
    await draw(dialog());
    expect(text()).toContain("Waiting for this turn to end");
    await tap("Waiting for this turn to end…Click to cancel.");
    expect(text()).not.toContain("Waiting for this turn to end");
    server.chat = { ...server.chat, status: "waiting" };
    await poll();
    expect(posted("w2")).toBe(false);
  });

  test("an open dialog sees the turn end without a status frame", async () => {
    server.chat = record("w3", { status: "working" });
    await draw(dialog());
    expect(section("Where it runs").textContent).toContain("Try again when this turn ends.");
    server.chat = { ...server.chat, status: "waiting" };
    await poll();
    expect(section("Where it runs").textContent).not.toContain("Try again when this turn ends.");
    const settled = reads("/api/managers/w3");
    await poll();
    expect(reads("/api/managers/w3")).toBe(settled);
  });

  test("closing the dialog leaves another view's live feed subscribed", async () => {
    const dropped = spyOn(ManagersSocket.prototype, "unsubscribe");
    try {
      await draw(dialog());
      await close();
      expect(dropped).not.toHaveBeenCalled();
    } finally { dropped.mockRestore(); }
  });

  test("Escape on a question inside the dialog leaves the dialog open", async () => {
    const done: string[] = [];
    await draw(dialog(() => done.push("closed")));
    flushSync(() => propsOf(panel()).onCancel!({ target: {}, currentTarget: {}, preventDefault() {}, stopPropagation() {} }));
    expect(done).toEqual([]);
    await escape();
    expect(done).toEqual(["closed"]);
  });

  test("taking it off asks first, reads the list again and stays on the page", async () => {
    window.location.hash = "#/workspace?root=r1&chat=c1";
    const done: string[] = [];
    await draw(dialog(() => done.push("closed"), () => done.push("reload")));
    await tap("Take off the list, keep the conversation");
    expect(server.asked).not.toContain("DELETE /api/managers/c1");
    await tap("Take it off");
    expect(server.asked).toContain("DELETE /api/managers/c1");
    expect(done).toEqual(["reload", "closed"]);
    expect(window.location.hash).toBe("#/workspace?root=r1");
  });

  test("shows only the names the server sent: a masked project stays masked", async () => {
    server.chat = record("c5", { cwd: "~/hidden-7", name: undefined });
    await draw(dialog());
    await unfold("Permissions");
    expect(text()).not.toContain("/work/");
    expect(text()).not.toContain("/Users/");
    expect(server.asked.filter((a) => /\/api\/(projects|roots|sessions\?)/.test(a))).toEqual([]);
  });

  test("Indonesian", async () => {
    setCurrentLang("id");
    try {
      await draw(dialog());
      for (const s of ["Rincian chat", "Tim dan bawaan", "Dibuka pertama untuk proyek ini", "Ingatan proyek", "Keluarkan dari list, simpan percakapan", "Buka tampilan teknis"]) expect(text()).toContain(s);
    } finally { setCurrentLang("en"); }
  });

  /** Puts the focus on the opening button, opens, presses Escape and expects the focus back there. */
  async function openAndEscape(open: () => Promise<void>): Promise<void> {
    Object.assign(document, { activeElement: opener });
    try {
      await open();
      expect(panel()).toBeDefined();
      Object.assign(document, { activeElement: null });
      await escape();
      expect(panel()).toBeUndefined();
      expect(focused).toBe(1);
    } finally { Object.assign(document, { activeElement: null }); }
  }

  const takeOff = async () => { await tap("Take off the list, keep the conversation"); await tap("Take it off"); };

  test("opens from the rail list; Escape closes and the focus goes back; taking it off reads the list again", async () => {
    let reloaded = 0;
    const view = { lines: [], editable: false, hintOf: () => "", homeOf: () => undefined, onPin() {}, onMark() {}, onMove() {}, onDrop() {} } as ChatsView;
    const c = { id: "c1", sessionId: "s-c1", title: "Shop chat", state: { state: "waiting" }, at: null, pinned: false, unread: false, created: null, agent: "manager" };
    await draw(<ChatsList view={view} open={[{ kind: "live", c: c as never, title: "Shop chat", at: null }]} past={[]} hrefOf={(id) => `#/workspace?chat=${id}`} chatId={undefined}
      onNavigate={() => {}} busyId={null} byOf={() => undefined} selectOf={() => ({ on: false, picking: false, toggle() {} }) as never} onOpenPast={() => {}} onRename={() => {}} onArchive={() => {}} onDelete={() => {}} onArchiveAll={() => {}} onForgot={() => { reloaded++; }} />);
    expect(server.asked).toEqual([]);
    await openAndEscape(() => tap("Chat details"));
    await tap("Chat details");
    await takeOff();
    expect(reloaded).toBe(1);
    expect(panel()).toBeUndefined();
  });

  test("opens from Central; Escape closes and the focus goes back", async () => {
    const central = record("c6", { agent: "central", central: true });
    server.chat = central;
    const base = globalThis.fetch;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
      String(input).split("?")[0] === "/api/managers" ? Promise.resolve(json({ managers: [central] })) : base(input, init)) as typeof fetch;
    try {
      await draw(<CentralPage params={new URLSearchParams("chat=c6")} />);
      await openAndEscape(() => tap("Chat details"));
      await tap("Chat details");
      await takeOff();
      expect(window.location.hash).toStartWith("#/workspace");
    } finally { globalThis.fetch = base; }
  });

  test("opens from the Workspace page's chat menu; taking it off stays in the Workspace", async () => {
    server.chat = record("c7");
    const base = globalThis.fetch;
    let listed = 0;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const path = String(input).split("?")[0]!;
      if (path === "/api/managers") { listed++; return Promise.resolve(json({ managers: [server.chat] })); }
      if (path === "/api/workspace/roots") return Promise.resolve(json({ roots: [{ id: "/work/shop", name: "shop" }] }));
      return base(input, init);
    }) as typeof fetch;
    window.location.hash = "#/workspace?root=%2Fwork%2Fshop&chat=c7";
    try {
      await draw(<WorkspacePage params={new URLSearchParams("root=/work/shop&chat=c7")} />);
      await openAndEscape(() => tap("Chat details"));
      await tap("Chat details");
      const before = listed;
      await takeOff();
      expect(server.asked).toContain("DELETE /api/managers/c7");
      expect(window.location.hash).toBe("#/workspace?root=%2Fwork%2Fshop");
      expect(listed).toBeGreaterThan(before);
    } finally { globalThis.fetch = base; }
  });

  test("the chat menu opens the dialog; a chat without a record keeps the old link", async () => {
    let opened = 0;
    await draw(<ChatMenuItems chat={{ details: "#/managers/c1", onDetails: () => { opened++; } }} />);
    await tap("Chat details");
    expect(opened).toBe(1);
    expect(named("A")).toHaveLength(0);
    await draw(<ChatMenuItems chat={{ details: "#/managers/c1" }} />);
    expect(text()).toBe("Open technical view");
    expect(named("A")[0]!.getAttribute!("href")).toBe("#/managers/c1");
  });

  test("changing the pin reads the chat again", async () => {
    await draw(dialog());
    const before = reads("/api/managers/c1");
    flushSync(() => propsOf(all((n) => n.getAttribute?.("role") === "switch")[0]!).onChange!({}));
    await settle();
    expect(server.asked).toContain("POST /api/managers/c1/pin");
    expect(reads("/api/managers/c1")).toBe(before + 1);
  });
});
