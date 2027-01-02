import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { QuickPast } from "../src/voice/quick.types.ts";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { QuickPastRow } from "../src/web/components/quick.past.row.tsx";
import { ActiveBody } from "../src/web/components/workspace.active.body.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { setQuickRow, type QuickRowState } from "../src/web/lib/quick.client.ts";
import { loadPast, OPEN_READ_MS, ROW_STAYS_MS, useChatOrders, voiceOrders } from "../src/web/lib/quick.past.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-2373: an ended voice order stays in the chat, where he said it, and is never there beside the row above the box.

/** What GET /api/quick answers per chat; a number is an HTTP status. */
const lists: Record<string, unknown> = {};
const timers: { fn: () => void; ms: number; id: number }[] = [];
const real = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
let ids = 0;
let reads = 0;

beforeAll(() => {
  globalThis.fetch = (async (input: unknown) => {
    reads++;
    const id = new URL(String(input), "http://x").searchParams.get("manager")!;
    const body = lists[id] ?? { orders: [] };
    return new Response(JSON.stringify(typeof body === "number" ? { error: "no" } : body), { status: typeof body === "number" ? body : 200 });
  }) as typeof fetch;
});
afterAll(() => { Object.assign(globalThis, real); });
afterEach(() => { setQuickRow(null); setCurrentLang("en"); });

const order = (over: Partial<QuickPast> = {}): QuickPast => ({ page: "p", turn: 1, at: "2026-12-30T10:00:00.000Z", words: "buka Safari", mac: "bips-iMac", end: "done", did: [], unsure: [], ...over });
const row = (over: Partial<QuickRowState> = {}): QuickRowState => ({ managerId: "m1", turn: 1, page: "p", heard: "buka Safari", mac: "bips-iMac", step: null, did: [], unsure: [], end: { how: "done" }, stop: () => {}, ...over });
const html = (over: Partial<QuickPast> = {}) => renderToStaticMarkup(<QuickPastRow order={order(over)} name="Sari" />);
const load = async (chat: string, ...orders: QuickPast[]) => { lists[chat] = { orders }; await loadPast(chat); };
const where = (chat: string, r: QuickRowState | null) => {
  const v = voiceOrders(chat, r);
  return { row: !!v.row, chat: v.orders.map((o) => `${o.page}:${o.turn}`) };
};

/** Holds the timers, so the 4 s in the row pass only when a test says so. */
async function timed(run: (pass: () => Promise<void>) => Promise<void>): Promise<void> {
  Object.assign(globalThis, {
    setTimeout: (fn: () => void, ms = 0) => { timers.push({ fn, ms, id: ++ids }); return ids; },
    clearTimeout: (id: number) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
  });
  const settle = () => new Promise<void>((r) => { real.setTimeout(r, 5); });
  try {
    await run(async () => {
      await settle();
      for (const t of timers.splice(0)) t.fn();
      await settle();
    });
  } finally {
    timers.length = 0;
    Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout });
  }
}

describe("row or chat", () => {
  test("done and waiting: 4 s in the row, then only in the chat", () => timed(async (pass) => {
    lists.m1 = { orders: [order()] };
    setQuickRow(row());
    expect(timers.map((t) => t.ms)).toContain(ROW_STAYS_MS);
    expect(where("m1", row())).toEqual({ row: true, chat: [] });
    await pass();
    expect(where("m1", row())).toEqual({ row: false, chat: ["p:1"] });
  }));

  test("the row stays while it runs, carries his words, or is not in the list; the list is asked again", () => timed(async (pass) => {
    lists.m2 = { orders: [] };
    const r = row({ managerId: "m2", page: "q" });
    const before = reads;
    setQuickRow(r);
    for (let i = 0; i < 4; i++) await pass();
    expect(reads - before).toBe(3);
    expect(where("m2", r)).toEqual({ row: true, chat: [] });
    await load("m2", order({ page: "q" }));
    expect(where("m2", r)).toEqual({ row: false, chat: ["q:1"] });
    expect(where("m2", { ...r, inTurn: true })).toEqual({ row: true, chat: [] });
    expect(where("m2", { ...r, end: null })).toEqual({ row: true, chat: [] });
  }));

  test("he speaks again within 4 s: the row is the new order's, the old one is in the chat", () => timed(async (pass) => {
    lists.m1 = { orders: [order({ page: "s" })] };
    setQuickRow(row({ page: "s" }));
    await pass();
    const next = row({ page: "s", turn: 2, end: null });
    setQuickRow(next);
    expect(where("m1", next)).toEqual({ row: true, chat: ["s:1"] });
  }));

  test("two chats show only their own", async () => {
    await load("a", order({ page: "a" }));
    await load("b", order({ page: "b" }));
    expect(where("a", row({ managerId: "b", page: "b" }))).toEqual({ row: false, chat: ["a:1"] });
    expect(where("b", null).chat).toEqual(["b:1"]);
  });

  test("a 404 or an answer that is no list keeps what it had; odd entries are made drawable", async () => {
    await load("old", order({ page: "o" }));
    for (const bad of [404, { kind: "pass" }, { orders: "no" }, "no"]) {
      lists.old = bad;
      await loadPast("old");
      expect(where("old", null).chat).toEqual(["o:1"]);
    }
    lists.odd = { orders: [null, { page: "z", turn: 1, end: "?", why: "new-reason", did: null }] };
    await loadPast("odd");
    const [only] = voiceOrders("odd", null).orders;
    expect(only).toMatchObject({ end: "handed", did: [], words: "" });
    expect(renderToStaticMarkup(<QuickPastRow order={only!} />)).toContain("Nothing was done yet. The manager carries on.");
  });

  test("older than the first loaded message waits while earlier ones can be loaded", async () => {
    await load("e", order({ page: "e", at: "2026-12-30T08:00:00.000Z" }), order({ page: "e", turn: 2 }));
    const Probe = ({ more }: { more: boolean }) => <>{useChatOrders("e", more, [{ ts: "2026-12-30T09:00:00.000Z" }], []).map((o) => o.turn).join()}</>;
    expect(renderToStaticMarkup(<Probe more />)).toBe("2");
    expect(renderToStaticMarkup(<Probe more={false} />)).toBe("1,2");
  });
});

type Said = Parameters<typeof useChatOrders>[2];
type Pending = Parameters<typeof useChatOrders>[3];

/** `useChatOrders` mounted as the chat uses it, with held timers for the repeated reads. */
async function chatOf(chat: string, run: (c: {
  shown(): string;
  render(messages?: Said, pending?: Pending): Promise<void>;
  /** The 3 s pass once. */
  pass(): Promise<void>;
  reading(): boolean;
}) => Promise<void>): Promise<void> {
  const restore = installTinyDom();
  const box = tinyBox();
  const root = createRoot(box);
  const every = new Map<number, () => void>();
  const realEvery = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  Object.assign(globalThis, {
    setInterval: (fn: () => void, ms: number) => { if (ms !== OPEN_READ_MS) return realEvery.setInterval(fn, ms); every.set(++ids, fn); return ids; },
    clearInterval: (id: number) => { if (!every.delete(id)) realEvery.clearInterval(id); },
  });
  let out: readonly QuickPast[] = [];
  const Probe = ({ messages, pending }: { messages: Said; pending: Pending }) => { out = useChatOrders(chat, false, messages, pending); return null; };
  const settle = () => Bun.sleep(20);
  try {
    await run({
      shown: () => out.map((o) => `${o.page}:${o.turn}`).join(),
      async render(messages = [], pending = []) { flushSync(() => root.render(<Probe messages={messages} pending={pending} />)); await settle(); },
      async pass() { for (const fn of [...every.values()]) fn(); await settle(); },
      reading: () => every.size > 0,
    });
  } finally {
    flushSync(() => root.unmount());
    expect(every.size).toBe(0);
    await settle(); // React's scheduler still reads window
    Object.assign(globalThis, realEvery);
    restore();
  }
}

const NAMED = "buka Safari\n\n[By voice (order p:1): Stopped]";
const user = (text: string, id = "u1") => ({ id, role: "user", text });

describe("an order his chat already says in a message", () => {
  test("1-3: a failed send shows only its bubble; dismissed, the order; landed, only the message", async () => {
    lists.fail = { orders: [order()] };
    await chatOf("fail", async (c) => {
      // A row from here keeps the note apart; one listed by the host has it in its words.
      for (const bubble of [{ text: "buka Safari", context: "By voice (order p:1): Stopped" }, { text: NAMED }]) {
        await c.render([], [bubble]);
        expect(c.shown()).toBe("");
        await c.render([], []);
        expect(c.shown()).toBe("p:1");
      }
      await c.render([user(NAMED)], []);
      expect(c.shown()).toBe("");
    });
  });

  test("4, 7, 10: named by key only, also on a page that only holds the list; two joined messages hide both", async () => {
    lists.named = { orders: [order(), order({ turn: 2 })] };
    await chatOf("named", async (c) => {
      for (const other of [user("buka Safari\n\n[By voice: Stopped]"), user("buka Safari"), { id: "a1", role: "assistant", text: NAMED }]) {
        await c.render([other]);
        expect(c.shown()).toBe("p:1,p:2");
      }
      await c.render([user(NAMED)]);
      expect(c.shown()).toBe("p:2");
      await c.render([user(`${NAMED}\n\ndua\n\n[By voice (order p:2): done]`)]);
      expect(c.shown()).toBe("");
    });
  });

  test("5: opened while an order runs, the list is read again until it is over", async () => {
    lists.run = { orders: [], open: true };
    await chatOf("run", async (c) => {
      await c.render();
      expect([c.shown(), c.reading()]).toEqual(["", true]);
      lists.run = { orders: [order()], open: false };
      await c.pass();
      expect([c.shown(), c.reading()]).toEqual(["p:1", false]);
    });
  });

  test("6: nothing open: one read per new message of his, none repeated; a failed read ends the repeats", async () => {
    lists.still = { orders: [], open: false };
    await chatOf("still", async (c) => {
      const before = reads;
      await c.render([user("a")]);
      await c.pass();
      await c.render([user("a"), { id: "a1", role: "assistant", text: "b" }]);
      expect([reads - before, c.reading()]).toEqual([1, false]);
      lists.still = { orders: [], open: true };
      await c.render([user("a"), user("c", "u2")]);
      expect([reads - before, c.reading()]).toEqual([2, true]);
      lists.still = 500;
      await c.pass();
      await c.pass();
      expect([reads - before, c.reading()]).toEqual([3, false]);
    });
  });

  test("unmounting ends the repeats; a hidden tab is not read", async () => {
    lists.gone = { orders: [], open: true };
    await chatOf("gone", async (c) => {
      await c.render();
      const before = reads;
      Object.assign(document, { visibilityState: "hidden" });
      try {
        await c.pass();
        expect(reads).toBe(before);
      } finally {
        Object.assign(document, { visibilityState: "visible" });
      }
      expect(c.reading()).toBe(true);
    });
  });
});

describe("in the chat", () => {
  test("his words, the chip, how it ended and on which Mac, in both languages", () => {
    const out = html();
    for (const part of ["buka Safari", "Voice order", "Done on bips-iMac", "lucide-check"]) expect(out).toContain(part);
    expect(out).not.toContain("aria-expanded");
    setCurrentLang("id");
    const id = html({ end: "stopped", unsure: ['app "Safari"'] });
    for (const part of ["Perintah suara", "Dihentikan di bips-iMac", "Buka Safari", "belum pasti berhasil"]) expect(id).toContain(part);
  });

  test("handed on a locked Mac with nothing moved: the reason and the manager's name, no button", () => {
    const out = html({ end: "handed", why: "locked" });
    expect(out).toContain("The Mac is locked, so nothing was done yet. Sari carries on.");
    expect(out).not.toContain("<button");
  });

  test("9: 12 steps are folded; opening shows all, in a list with no height limit", async () => {
    const restore = installTinyDom();
    const box = tinyBox();
    const root = createRoot(box);
    try {
      flushSync(() => root.render(<QuickPastRow order={order({ did: Array.from({ length: 12 }, (_, i) => `app "App${i}"`) })} />));
      expect(markupOf(box)).toContain('aria-expanded="false"');
      expect(markupOf(box)).not.toContain("App0");
      flushSync(() => press(box, "Done on bips-iMac"));
      const out = markupOf(box);
      expect(out).toContain('aria-expanded="true"');
      for (const step of ["Open App0", "Open App11"]) expect(out).toContain(step);
      expect(out).not.toContain("max-h-40");
      expect(out).not.toContain("earlier step");
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(20); // React's scheduler still reads window
      restore();
    }
  });

  test("very long words and one long word may wrap", () => {
    const out = html({ words: "a".repeat(2_000) });
    expect(out).toContain("break-words whitespace-pre-wrap");
    expect(out).toContain("max-w-[85%]");
  });

  test("an order stands between the messages before and after it", () => {
    let view = emptyView();
    view = reduceView(view, { type: "user", uuid: "u1", text: "before-words", at: Date.parse("2026-12-30T09:00:00Z") } as never);
    view = reduceView(view, { type: "user", uuid: "u2", text: "after-words", at: Date.parse("2026-12-30T11:00:00Z") } as never);
    const out = renderToStaticMarkup(<ChatThread view={view} earlier={{ items: [], before: null, loading: false, error: null } as never} onLoadEarlier={() => {}} hasTranscript={false}
      pending={[]} onDismissPending={() => {}} running={false} crew={{ speaker: CLAUDE_SPEAKER }} restarts={[{ key: "v", at: order().at, node: <QuickPastRow order={order()} /> }]} />);
    expect(out.indexOf("buka Safari")).toBeGreaterThan(out.indexOf("before-words"));
    expect(out.indexOf("after-words")).toBeGreaterThan(out.indexOf("buka Safari"));
  });

  test("a chat with only voice orders shows them, not the greeting", async () => {
    await load("only", order({ page: "g" }));
    const noop = () => {};
    const data = {
      s: { view: emptyView(), approvals: [] }, act: { earlier: { items: [], before: null, loading: false, error: null }, actions: {} }, scroll: { ref: { current: null }, atBottom: true, jump: noop, follow: noop },
      out: { pending: [] }, locator: {}, board: {}, paths: {}, standing: false, readOnly: false, deviceNames: {}, hidePaths: false, catching: {},
    };
    const facts = { startup: null, empty: true, central: false, turnRuns: false, cards: { approvals: [], requests: [] }, crew: { speaker: CLAUDE_SPEAKER } };
    const out = renderToStaticMarkup(<ActiveBody manager={{ id: "only", transcriptPath: null, restarts: [] } as never} data={data as never} facts={facts as never} over={null} />);
    closeManagersSocket(); // the render opened it, and there is no page address to connect to
    expect(out).toContain("buka Safari");
    expect(out).toContain("Done on bips-iMac");
  });
});
