import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { QuickPastRow } from "../src/web/components/quick.past.row.tsx";
import { QuickRowView } from "../src/web/components/quick.row.tsx";
import { REFUSED_MS, ScreenChip, switchScreen } from "../src/web/components/screen.chip.tsx";
import { enterPanel } from "../src/web/components/ui/popover.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { setQuickRow, type QuickRowState } from "../src/web/lib/quick.client.ts";
import { loadPast, MODE_READ_MS, orderShown, useChatOrders, voiceOrders } from "../src/web/lib/quick.past.ts";
import { screenMode, setScreenMode } from "../src/web/lib/screen.mode.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import type { QuickMode, QuickOut, QuickPast } from "../src/voice/quick.types.ts";
import { chatFacts } from "../src/web/components/workspace.active.data.tsx";
import { PendingBubbles } from "../src/web/components/workspace.chat.pending.tsx";
import { boxSends } from "../src/web/lib/screen.gate.ts";
import { runTyped, type TypedDeps } from "../src/web/lib/screen.typed.ts";
import { useWorkspaceSend } from "../src/web/lib/workspace.send.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// T-2674: the on screen mode at the message box, and what a typed order did and answered.

const real = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, WebSocket: globalThis.WebSocket };
const realLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
/** What the page posted, and what /api/quick answers: a number is an HTTP status. */
let posted: Record<string, unknown>[] = [];
let reads = 0;
const desk: string[] = [];
let answer: unknown = {};

beforeAll(() => {
  // The composer's live feeds must not reach a real dashboard.
  globalThis.WebSocket = class { send() {} close() {} } as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, "location", { value: { protocol: "http:", host: "localhost", hash: "" }, configurable: true, writable: true });
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    if (String(input).includes("/api/session")) return Response.json({ write: true, token: "t" });
    if (String(input).includes("/api/desktop")) {
      desk.push(`${init?.method ?? "GET"} ${String(input)}`);
      return Response.json({ state: init?.method === "POST" ? "ready" : "stopped" });
    }
    if (!String(input).includes("/api/quick")) return Response.json({ error: "not served" }, { status: 404 });
    if (init?.method === "POST") posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    else reads++;
    return typeof answer === "number" ? Response.json({ error: "no" }, { status: answer }) : Response.json(answer);
  }) as typeof fetch;
});
afterAll(() => {
  Object.assign(globalThis, real);
  if (realLocation) Object.defineProperty(globalThis, "location", realLocation);
  else delete (globalThis as { location?: unknown }).location;
});
afterEach(() => {
  Object.assign(globalThis, { setTimeout: real.setTimeout, setInterval: real.setInterval, clearInterval: real.clearInterval });
  setCurrentLang("en");
  posted = [];
  answer = {};
  for (const id of ["m1", "m2"]) setScreenMode(id, null);
});

const MODE: QuickMode = { managerId: "m1", app: "Calculator", mac: "Studio" };
const chip = (id = "m1") => renderToStaticMarkup(<ScreenChip managerId={id} onLeft={() => {}} />);
const plain = (html: string) => html.replace(/<[^>]*>/g, "");

/** Draws into the tiny page and hands over its box. */
async function mounted(node: ReactNode, run: (box: HTMLElement) => Promise<void>): Promise<void> {
  const restore = installTinyDom();
  const box = tinyBox();
  const root = createRoot(box);
  try {
    flushSync(() => root.render(node));
    await run(box);
  } finally {
    flushSync(() => root.unmount());
    await Bun.sleep(20); // React's scheduler still reads window
    restore();
  }
}

describe("the chip", () => {
  test("names the program and the Mac, with a way out; without a program only the Mac", () => {
    setScreenMode("m1", MODE);
    expect(plain(chip())).toContain("On screen · Calculator · Studio");
    expect(chip()).toContain('aria-label="Leave On screen"');
    setScreenMode("m1", { ...MODE, app: null });
    expect(plain(chip())).toContain("On screen · Studio");
    expect(plain(chip())).not.toContain("Calculator");
  });

  test("without a mode there is nothing, and no empty space; another chat's mode is not shown", () => {
    expect(chip()).toBe("");
    setScreenMode("m1", MODE);
    expect(chip("m2")).toBe("");
  });

  test("says who has the mouse or that the Mac is locked, and nothing while his own hand is on it", () => {
    setScreenMode("m1", { ...MODE, waits: "busy", who: "coder" });
    expect(chip()).toContain("Waiting: coder is using the mouse");
    setCurrentLang("id");
    expect(chip()).toContain("Menunggu: coder sedang memakai mouse");
    expect(chip()).toContain('aria-label="Keluar dari Di layar"');
    setScreenMode("m1", { ...MODE, waits: "locked" });
    expect(chip()).toContain("Menunggu: Mac terkunci");
    setCurrentLang("en");
    expect(chip()).toContain("Waiting: the Mac is locked");
    setScreenMode("m1", { ...MODE, waits: "paused" });
    expect(chip()).not.toContain("Waiting");
  });

  test("a very long program or Mac name is cut, and the × keeps its size", () => {
    setScreenMode("m1", { ...MODE, app: "A".repeat(80), mac: "M".repeat(80) });
    const out = chip();
    expect(out).toMatch(/<p title="On screen · A{80} · M{80}" class="min-w-0 flex-1 truncate">/);
    expect(/<button[^>]*aria-label="Leave On screen"[^>]*>/.exec(out)![0]).toContain("flex-none");
  });

  test("× turns it off, puts focus back and the chip goes", async () => {
    setScreenMode("m1", MODE);
    answer = { kind: "pass", mac: "Studio", mode: null };
    let left = 0;
    await mounted(<ScreenChip managerId="m1" onLeft={() => { left++; }} />, async (box) => {
      press(box, "Leave On screen");
      await Bun.sleep(30);
      expect(left).toBe(1);
      expect(posted).toEqual([expect.objectContaining({ do: "off", managerId: "m1" })]);
      expect(markupOf(box)).toBe("");
    });
  });
});

describe("turning it on by hand", () => {
  /** Holds the timer that takes the sentence away. */
  const held = () => {
    const timers: (() => void)[] = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number) => (ms === REFUSED_MS ? (timers.push(fn), 0) : real.setTimeout(fn, ms))) as typeof setTimeout;
    return timers;
  };
  const refusedWith = async (why: string | undefined, who?: string) => {
    answer = { kind: "pass", why, who, mac: "Studio", mode: null };
    await switchScreen("m1", true);
    return chip();
  };

  test("refused because Hands-free is off: one sentence with a link to it, gone after 6 s", async () => {
    const timers = held();
    const out = await refusedWith("off");
    expect(out).toContain(`${DESKTOP_NAME} is off.`);
    expect(out).toContain('href="#/desktop"');
    expect(out).toContain('role="alert"');
    expect(REFUSED_MS).toBe(6_000);
    timers.at(-1)!();
    expect(chip()).toBe("");
  });

  test("another reason has no link, and a second try replaces the first sentence", async () => {
    const timers = held();
    await refusedWith("off");
    const out = await refusedWith("busy", "coder");
    expect(out).toContain("Coder is using the Mac.");
    expect(out).not.toContain(`${DESKTOP_NAME} is off`);
    expect(out).not.toContain("href=");
    expect(chip("m2")).toBe("");
    timers.at(-1)!();
  });

  test("a call that did not get through is said too; one that worked says nothing", async () => {
    const timers = held();
    answer = 500;
    await switchScreen("m1", true);
    expect(chip()).toContain("On screen could not be turned on just now.");
    setScreenMode("m1", MODE);
    await switchScreen("m1", false);
    expect(chip()).toContain("On screen could not be left just now.");
    answer = { kind: "pass", mac: "Studio", mode: MODE };
    await switchScreen("m1", true);
    expect(chip()).not.toContain('role="alert"');
    for (const t of timers) t();
  });
});

const attach = { rootId: "/p", items: [], notice: null, add: () => [], remove() {}, clear() {}, restore: () => 0, uploading: false, failed: false };
const composer = (managerId = "m1") => createElement(WorkspaceComposer, { managerId,onSend: () => {}, working: false, onStop() {}, onNewChat() {}, onBrowse() {}, meta: EMPTY_META, attach, placeholder: "Reply" } as never);
const entry = () => /<button[^>]*role="menuitemcheckbox"[^>]*>/.exec(renderToStaticMarkup(composer()))![0];

describe("the + menu", () => {
  test("On screen is a checkbox entry that follows the mode, in the group of upload and mention", () => {
    expect(entry()).toContain('aria-checked="false"');
    const out = renderToStaticMarkup(composer());
    expect(out.indexOf("menuitemcheckbox")).toBeGreaterThan(out.indexOf("Mention a project file"));
    expect(out.indexOf("menuitemcheckbox")).toBeLessThan(out.indexOf('role="separator"'));
    setScreenMode("m1", MODE);
    expect(entry()).toContain('aria-checked="true"');
  });

  test("a click turns it on, the next one off", async () => {
    answer = { kind: "pass", mac: "Studio", mode: MODE };
    await mounted(composer(), async (box) => {
      press(box, "On screen");
      await Bun.sleep(30);
      expect(posted.at(-1)).toMatchObject({ do: "on", managerId: "m1" });
      expect(screenMode("m1")).toEqual(MODE);
      answer = { kind: "pass", mac: "Studio", mode: null };
      press(box, "On screen");
      await Bun.sleep(30);
      expect(posted.at(-1)).toMatchObject({ do: "off" });
      expect(screenMode("m1")).toBeNull();
    });
  });

  test("says what it uses while off, and shows the check mark in its place while on", () => {
    const row = () => /<button[^>]*role="menuitemcheckbox".*?<\/button>/.exec(renderToStaticMarkup(composer()))![0];
    expect(row()).toContain('aria-label="On screen"');
    expect(row()).toMatch(/<span aria-hidden="true" class="ml-auto[^"]*text-muted-foreground">mouse and keyboard<\/span>/);
    expect(row()).not.toContain("lucide-check");
    setScreenMode("m1", MODE);
    expect(row()).not.toContain("mouse and keyboard");
    expect(row()).toContain("lucide-check");
    setScreenMode("m1", null);
    setCurrentLang("id");
    expect(row()).toContain(">mouse dan keyboard</span>");
  });

  test("the chip stands above the steps of a typed order", async () => {
    // Its own chat and page: the list and its repeated reads are held for the whole run.
    setScreenMode("m-order", { ...MODE, managerId: "m-order" });
    await import("../src/web/components/screen.chip.tsx");
    setQuickRow({ ...ROW, managerId: "m-order", page: "p-order", typed: true, end: null, step: "Press 9" });
    await mounted(composer("m-order"), async (box) => {
      await Bun.sleep(30);
      const out = markupOf(box);
      expect(out.indexOf('aria-label="Leave On screen"')).toBeGreaterThan(-1);
      expect(out.indexOf('aria-label="Leave On screen"')).toBeLessThan(out.indexOf("Press 9"));
    });
    // A removed row is read for until the list holds it; hold it, so the reads end here.
    answer = { orders: [order({ page: "p-order" })] };
    setQuickRow(null);
    await Bun.sleep(30);
    setScreenMode("m-order", null);
  });

  test("the arrow keys of the menu reach it", () => {
    let asked = "";
    const panel = { contains: () => false, focus() {}, querySelector: (s: string) => { asked += s; return null; } };
    enterPanel(panel as unknown as HTMLElement, null, false);
    expect(asked).toContain("[role=menuitemcheckbox]:not(:disabled)");
  });

  test("the chip's code is not in the first load", async () => {
    const source = await Bun.file(new URL("../src/web/components/workspace.composer.tsx", import.meta.url)).text();
    expect(source).not.toMatch(/^import .*screen\.(chip|typed)/m);
  });
});

const order = (over: Partial<QuickPast> = {}): QuickPast => ({ page: "p", turn: 1, at: "2026-12-30T10:00:00.000Z", words: "10 x 9 berapa?", mac: "Studio", end: "done", did: ['click "9"'], unsure: [], ...over });
const past = (over: Partial<QuickPast> = {}) => renderToStaticMarkup(<QuickPastRow order={order(over)} />);

describe("a kept order", () => {
  test("the answer comes first in normal text, then the muted steps line; a typed one says On screen", () => {
    const out = past({ said: "90", typed: true });
    expect(out).toContain('<p class="max-w-full text-sm break-words whitespace-pre-wrap text-foreground">90</p>');
    expect(out.indexOf(">90<")).toBeLessThan(out.indexOf("Done on Studio"));
    expect(out).toContain('aria-label="On screen"');
    expect(out).not.toContain("Voice order");
    setCurrentLang("id");
    expect(past({ typed: true })).toContain("Di layar");
  });

  test("a spoken one differs only by the answer; without one it is as before", () => {
    const spoken = past({ said: "90" });
    expect(spoken).toContain("Voice order");
    expect(spoken.replace(/<p class="max-w-full text-sm[^"]*">90<\/p>/, "")).toBe(past());
    expect(past()).not.toContain("whitespace-pre-wrap text-foreground");
  });
});

describe("the ended line", () => {
  test("names the program and the Mac, spoken or typed; without a program as before", () => {
    for (const typed of [true, undefined] as const) {
      expect(past({ app: "Calculator", typed })).toContain("Done in Calculator · Studio");
      expect(past({ app: "Calculator", end: "stopped", typed })).toContain("Stopped in Calculator · Studio");
    }
    expect(past()).toContain("Done on Studio");
    expect(past({ app: "Calculator", end: "handed" })).not.toContain("Calculator");
    setCurrentLang("id");
    expect(past({ app: "Calculator" })).toContain("Selesai di Calculator · Studio");
    expect(past({ app: "Calculator", end: "stopped" })).toContain("Dihentikan di Calculator · Studio");
    expect(past()).toContain("Selesai di Studio");
  });

  test("the program comes with the list; an order without one, or with no text there, reads as before", async () => {
    answer = { orders: [order(), order({ turn: 2, app: "Calculator" }), order({ turn: 3, app: 7 as never })] };
    await loadPast("m-app");
    expect(voiceOrders("m-app", null).orders.map((o) => o.app)).toEqual([undefined, "Calculator", undefined]);
  });
});

const ROW: QuickRowState ={ managerId: "m1", turn: 1, page: "p", heard: "10 x 9 berapa?", mac: "Studio", step: null, did: ['Click "9"'], unsure: [], end: { how: "done" }, stop() {} };

describe("the live row", () => {
  test("of a typed order is labelled On screen, leaves his words out and ends with the answer", () => {
    const out = renderToStaticMarkup(<QuickRowView row={{ ...ROW, typed: true, said: "90" }} />);
    expect(out).toContain('aria-label="On screen"');
    expect(out).not.toContain("10 x 9");
    expect(out.indexOf(">90<")).toBeGreaterThan(out.indexOf('role="status"'));
    expect(out).toContain("text-sm break-words whitespace-pre-wrap text-foreground");
  });

  test("of a typed order has one line with the step and Stop, without the title and the Mac the chip below names", () => {
    const running = renderToStaticMarkup(<QuickRowView row={{ ...ROW, typed: true, end: null, step: "Press 9" }} />);
    expect(plain(running)).not.toContain("On screen");
    expect(running).not.toContain("Studio");
    expect(running.indexOf("<ul")).toBeLessThan(running.indexOf('role="status"'));
    expect(running).toMatch(/<div class="flex min-w-0 items-center gap-2"><p role="status"[^>]*flex-1.*Press 9.*<\/p><button.*Stop<\/button><\/div>/);
    for (const how of ["lost", "stopped"] as const) {
      const ended = renderToStaticMarkup(<QuickRowView row={{ ...ROW, typed: true, end: { how } }} />);
      expect(ended).toMatch(/<div class="flex min-w-0 items-center gap-2"><p role="status"/);
      expect(ended).not.toContain("<button");
    }
  });

  test("of a spoken order keeps his words", () => {
    const out = renderToStaticMarkup(<QuickRowView row={ROW} />);
    expect(out).toContain('aria-label="Voice order"');
    expect(out).toContain("10 x 9 berapa?");
    expect(out).not.toContain("whitespace-pre-wrap");
  });
});

describe("a bubble held on the page", () => {
  /** A typed order through the real gate and typed route, over the real list of sends; the quick agent answers `go`. */
  async function typedOrder(go: QuickOut, check: (at: () => Promise<{ sending: boolean; working: boolean; bubble: string }>, send: () => Promise<boolean>, judged: () => void) => Promise<void>) {
    let out!: ReturnType<typeof useWorkspaceSend>;
    const Probe = () => { out = useWorkspaceSend("m1"); return null; };
    await mounted(createElement(Probe), async () => {
      let judged = () => {};
      const answered = new Promise<void>((r) => { judged = r; });
      const deps: TypedDeps = {
        call: async (c) => { if (c.do !== "go") return new Promise<QuickOut>(() => {}); await answered; return go; },
        orderShown: () => new Promise<boolean>(() => {}), loadPast: async () => {}, wait: () => new Promise<void>(() => {}),
      };
      const box = boxSends({
        chat: "m1", out: { send: (...a) => out.send(...a), hold: (...a) => out.hold(...a) }, fresh: true, uuid: () => undefined, named: () => false, box: () => null, leaving: () => {},
        load: async () => ({ warm: () => {}, runTyped: (o) => runTyped(o, deps) }),
      });
      const at = async () => {
        await Bun.sleep(10); // React draws the list of sends
        const data = {
          s: { view: { chat: { messages: [], streaming: {}, turn: "idle" }, workerViews: [], workers: [], shells: [], footers: [] }, approvals: [] },
          act: { earlier: { items: [], loading: false } }, out, teamData: {}, meta: {}, board: {}, shellInfos: [], requests: [], catching: { checking: undefined },
        };
        const { sending, working } = chatFacts(data as never, { id: "m1", agent: "claude", status: "running", transcriptPath: null } as never, { entries: [] } as never, { onOpenChanges: () => {} });
        return { sending, working, bubble: renderToStaticMarkup(<ul><PendingBubbles pending={out.pending} running={false} name="Claude" onDismissPending={() => {}} /></ul>) };
      };
      await check(at, () => box.onSend("open Calculator", []), () => judged());
    });
  }

  test("is no work of the manager while judged, and says On screen instead of sending once the order took the words", async () => {
    await typedOrder({ kind: "steps", mac: "Studio", more: true }, async (at, send, judged) => {
      const sent = send();
      const judging = await at();
      expect(judging).toMatchObject({ sending: false, working: false });
      expect(judging.bubble).toContain("Sending…");
      judged();
      await sent;
      const taken = await at();
      expect(taken).toMatchObject({ sending: false, working: false });
      expect(taken.bubble).toContain("open Calculator");
      expect(taken.bubble).toContain("On screen");
      expect(taken.bubble).not.toContain("Sending…");
    });
    // The row of this order goes now, with its reads of the chat over, so none of them reaches a later file.
    globalThis.setTimeout = ((fn: () => void, ms?: number) => real.setTimeout(fn, ms && ms >= 1_000 ? 0 : ms)) as typeof setTimeout;
    setQuickRow(null);
    await Bun.sleep(30);
  });

  test("handed to the manager after all, the words are an ordinary send that counts as working", async () => {
    const served = globalThis.fetch;
    // The manager's answer to the send is still out.
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    try {
      await typedOrder({ kind: "pass", mac: "Studio" }, async (at, send, judged) => {
        void send();
        expect((await at()).sending).toBe(false);
        judged();
        const now = await at();
        expect(now).toMatchObject({ sending: true, working: true });
        expect(now.bubble).toContain("open Calculator");
        expect(now.bubble).not.toContain("On screen");
      });
    } finally {
      globalThis.fetch = served;
    }
  });
});

describe("a mode the manager turned on itself", () => {
  test("is read when its turn ends, and not while it works", async () => {
    const Probe = ({ working }: { working: boolean }) => { useChatOrders("m1", false, [], [], working); return null; };
    const restore = installTinyDom();
    const root = createRoot(tinyBox());
    const draw = async (working: boolean) => { flushSync(() => root.render(<Probe working={working} />)); await Bun.sleep(20); };
    try {
      answer = { orders: [], mode: null };
      await draw(true);
      const before = reads;
      await draw(true);
      expect(reads).toBe(before);
      answer = { orders: [], mode: MODE };
      await draw(false);
      expect(reads).toBe(before + 1);
      expect(screenMode("m1")).toEqual(MODE);
      await draw(false);
      expect(reads).toBe(before + 1);
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(20);
      restore();
    }
  });
});

describe("after Stop", () => {
  test("the sign says mouse and keyboard are stopped and offers Allow again, in both languages", () => {
    setScreenMode("m1", { ...MODE, waits: "stopped" });
    expect(chip()).toContain("Stopped. No agent can use the Mac.");
    expect(chip()).toMatch(/<button[^>]*>Allow again<\/button>/);
    expect(chip()).toContain("flex-wrap");
    setCurrentLang("id");
    expect(chip()).toContain("Dihentikan. Tidak ada agent yang bisa memakai Mac.");
    expect(chip()).toMatch(/<button[^>]*>Izinkan lagi<\/button>/);
  });

  test("the sentence and the button share one row that may wrap; other waits have no button", () => {
    setScreenMode("m1", { ...MODE, waits: "stopped" });
    expect(chip()).toMatch(/<div class="flex min-w-0 flex-wrap items-center[^"]*"><p role="status" class="[^"]*flex-1[^"]*">Stopped[^<]*<\/p><button[^>]*>Allow again<\/button>/);
    for (const waits of ["busy", "locked", undefined] as const) {
      setScreenMode("m1", { ...MODE, waits });
      expect(chip()).toContain('<p role="status"');
      expect(chip()).not.toContain("Allow again");
    }
  });

  test("Allow again makes the call of the Hands-free page, and nothing more is asked of him", async () => {
    setScreenMode("m1", { ...MODE, waits: "stopped" });
    answer = { orders: [] };
    await mounted(<ScreenChip managerId="m1" onLeft={() => {}} />, async (box) => {
      press(box, "Allow again");
      await Bun.sleep(30);
      expect(desk).toContain("POST /api/desktop/allow");
      for (const text of ["click Yes", "That did not work"]) expect(markupOf(box)).not.toContain(text);
    });
  });
});

describe("the sign under a typed order", () => {
  test("stands beside the time, as under the finished one", () => {
    const at = Date.now() - 60_000;
    const held = renderToStaticMarkup(<ul><PendingBubbles pending={[{ key: "k", text: "open Calculator", at, held: true, screen: true }]} running={false} name="Claude" onDismissPending={() => {}} /></ul>);
    const ended = past({ typed: true, words: "open Calculator", at: new Date(at).toISOString() });
    const row = /<div class="mt-1 flex min-w-0 flex-wrap items-center justify-end gap-2">.*?On screen<\/span><\/span><div/;
    expect(row.exec(ended)?.[0]).toBeDefined();
    expect(held).toContain(row.exec(ended)![0]);
  });
});

describe("the list", () => {
  test("keeps said and typed, and hands the mode on; an answer without one changes nothing", async () => {
    answer = { orders: [order({ said: "90", typed: true })], mode: MODE };
    await loadPast("m1");
    expect(voiceOrders("m1", null).orders[0]).toMatchObject({ said: "90", typed: true });
    expect(screenMode("m1")).toEqual(MODE);
    answer = { orders: [] };
    await loadPast("m1");
    expect(screenMode("m1")).toEqual(MODE);
    answer = { orders: [], mode: null };
    await loadPast("m1");
    expect(screenMode("m1")).toBeNull();
  });

  test("a read asked before the mode was turned does not put the old mode back", async () => {
    answer = { orders: [], mode: MODE };
    const read = loadPast("m1");
    setScreenMode("m1", null);
    await read;
    expect(screenMode("m1")).toBeNull();
  });

  test("an ended typed order moves to the chat as soon as the list holds it", async () => {
    answer = { orders: [order({ page: "t", typed: true })] };
    await loadPast("m1");
    expect(voiceOrders("m1", { ...ROW, page: "t", typed: true }).row).toBeNull();
    expect(voiceOrders("m1", { ...ROW, page: "t" }).row).not.toBeNull();
  });

  test("is read every 5 s while the mode is on, not while the page is hidden, and no more once it is off", async () => {
    const every = new Set<() => void>();
    globalThis.setInterval = ((fn: () => void, ms: number) => (ms === MODE_READ_MS ? (every.add(fn), fn) : real.setInterval(fn, ms))) as unknown as typeof setInterval;
    globalThis.clearInterval = ((id: unknown) => { if (!every.delete(id as () => void)) real.clearInterval(id as number); }) as typeof clearInterval;
    const Probe = () => { useChatOrders("m2", false, [], []); return null; };
    answer = { orders: [], mode: { ...MODE, managerId: "m2" } };
    await mounted(<Probe />, async () => {
      await Bun.sleep(30);
      expect(every.size).toBe(1);
      const before = reads;
      for (const fn of every) fn();
      expect(reads).toBe(before + 1);
      const doc = document as unknown as { visibilityState: string };
      doc.visibilityState = "hidden";
      for (const fn of every) fn();
      doc.visibilityState = "visible";
      expect(reads).toBe(before + 1);
      setScreenMode("m2", null);
      await Bun.sleep(30);
      expect(every.size).toBe(0);
    });
  });

  test("orderShown resolves once the list holds the order, when the tries are over, and when the reads fail", async () => {
    globalThis.setTimeout = ((fn: () => void, ms?: number) => real.setTimeout(fn, ms && ms >= 1_000 ? 0 : ms)) as typeof setTimeout;
    answer = { orders: [order({ page: "o" })] };
    let before = reads;
    expect(await orderShown("m1", "o:1")).toBe(true);
    expect(reads).toBe(before + 1);
    expect(await orderShown("m1", "o:1")).toBe(true);
    expect(reads).toBe(before + 1);
    for (const [i, gone] of [{ orders: [] }, 500].entries()) {
      answer = gone;
      before = reads;
      expect(await Promise.all([orderShown("m1", `x:${i}`), orderShown("m1", `x:${i}`)])).toEqual([false, false]);
      expect(reads).toBe(before + 3);
    }
  });
});
