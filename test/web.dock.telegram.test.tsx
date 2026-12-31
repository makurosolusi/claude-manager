import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatsState } from "../src/chats/chats.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { TgHistoryItem, TgHistoryPage } from "../src/telegram/telegram.verbs.types.ts";
import type { CardView } from "../src/web/components/workspace.dock.cards.tsx";
import { TELEGRAM_WIDGET_SHOWN, TelegramWidgetView, unsent, UnsentView, useTelegramCard } from "../src/web/components/workspace.dock.telegram.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { chatsStore } from "../src/web/lib/chats.use.ts";
import { widgetMeta } from "../src/web/lib/telegram.history.client.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const msg = (id: number, over: Partial<TgHistoryItem> = {}): TgHistoryItem => ({
  id, at: new Date(2026, 11, 19, 10, id).toISOString(), from: id % 2 ? "owner" : "bot", kind: "message", text: `message ${id}`, replyTo: null, media: null, buttons: [], forwarded: false, viaDashboard: false, status: id % 2 ? "received" : "sent", ...over,
});
const page = (over: Partial<TgHistoryPage> = {}): TgHistoryPage => ({ messages: [], more: false, queued: [], linked: true, bot: { name: "Bot", username: "bot" }, ...over });
const view = (p: TgHistoryPage | null, error: string | null = null) => renderToStaticMarkup(createElement(TelegramWidgetView, { page: p, error, onRetry: () => {} }));

describe("the Telegram widget", () => {
  test("names a message of the last day that could not be sent", () => {
    const now = new Date(2026, 11, 19, 12).getTime();
    const p = page({ messages: [msg(1), msg(2), msg(4, { status: "dropped", text: "The report" }), msg(6, { status: "dropped", at: new Date(2026, 11, 17).toISOString() })] });
    const rows = unsent(p, now);
    expect(rows.map((m) => m.id)).toEqual([4]);
    expect(unsent(page({ messages: [msg(1), msg(2)] }), now)).toEqual([]);
    expect(unsent(null, now)).toEqual([]);
    const out = renderToStaticMarkup(createElement(UnsentView, { rows }));
    expect(out).toContain("1 message could not be sent");
    expect(out).toContain("The report");
  });

  test("shows the last 5 messages as small two-line bubbles, media as a label, then the pages and See all", () => {
    const out = view(page({ messages: [msg(1), msg(2), msg(3), msg(5), msg(7), msg(8, { text: "", media: { type: "video", name: "", bytes: 1, file: "4.mp4" } })] }));
    expect(TELEGRAM_WIDGET_SHOWN).toBe(5);
    expect(out).toContain("1–5 of 6");
    expect(out).not.toContain("message 1");
    expect(out).toContain("message 2");
    expect(out).toContain("message 3");
    expect(out).toContain(">Video</p>");
    expect(out).not.toContain("<video");
    expect(out).toContain("line-clamp-2");
    expect(out).toMatch(/href="#\/inbox\?c=telegram"[^>]*>See all</);
    expect(out).toContain("max-sm:min-h-touch");
  });

  test("not linked offers Set up; no messages says what to send; errors and a stopped host offer a retry", () => {
    expect(view(page({ linked: false }))).toContain("Set up");
    expect(view(page())).toContain("Send /status to your bot.");
    expect(view(null, "offline")).toContain("Try again");
    expect(view(page({ hostDown: true }))).toContain("Retry");
    expect(view(null)).toContain('aria-busy="true"');
  });
});

describe("the closed line while his own Telegram is not linked", () => {
  const UNLINKED: ChatsState = { step: "unlinked", app: false, ended: false };
  const QUIET = page({ messages: [msg(2, { text: "All managers are quiet." })] });
  const NO_BOT = page({ linked: false, bot: null });
  const DROPPED = page({ messages: [msg(2, { status: "dropped", at: new Date().toISOString() })] });
  const whatsapp = { id: "net.whatsapp.WhatsApp", name: "WhatsApp", badge: "5", count: 5 };
  const real = Object.getOwnPropertyDescriptor(globalThis, "fetch")!;
  let restore = () => {};
  let chats: ChatsState | null;
  let bot: TgHistoryPage;
  let apps: object;
  beforeAll(() => {
    restore = installTinyDom();
    const answer = async (input: unknown) => {
      const url = String(input);
      if (url.startsWith("/api/session")) return Response.json({ token: "test-only", write: true });
      if (url === "/api/messages") return Response.json({ state: "ok", at: Date.now(), here: true, mac: "mini", apps: [], ...apps });
      if (url === "/api/chats") return chats ? Response.json(chats) : Response.json({ error: "broken" }, { status: 500 });
      return Response.json(bot);
    };
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: answer });
  });
  const forget = () => { Object.assign(chatsStore, { view: { state: null, trouble: null, okAt: null, thread: null, faces: new Map() } }); resetStore(); resetSession(); };
  afterEach(() => { forget(); setCurrentLang("en"); });
  afterAll(async () => { await Bun.sleep(20); Object.defineProperty(globalThis, "fetch", real); restore(); });

  async function closed(state: ChatsState | null, from: TgHistoryPage, over: object = {}): Promise<CardView> {
    forget();
    [chats, bot, apps] = [state, from, over];
    let card: CardView;
    const Card = () => { card = useTelegramCard(true); return null; };
    const root = createRoot(tinyBox());
    flushSync(() => root.render(createElement(Card)));
    for (const end = Date.now() + 2_000; card!.facts.loading && Date.now() < end; ) await Bun.sleep(5);
    flushSync(() => root.unmount());
    return card!;
  }

  test("the offer comes first, then what stands there today; no warning, no number, still a tile", async () => {
    const card = await closed(UNLINKED, QUIET);
    expect(card.meta).toBe(`Connect your Telegram · ${widgetMeta(QUIET)}`);
    expect(card.meta).toContain("All managers are quiet.");
    expect([card.warn, card.count, card.facts.still]).toEqual([false, undefined, true]);
    expect((await closed(UNLINKED, NO_BOT)).meta).toMatch(/^Connect your Telegram · \S/);
  });

  test("unread apps and unsent messages come first, without the offer", async () => {
    expect((await closed(UNLINKED, QUIET, { apps: [whatsapp] })).meta).toBe("WhatsApp 5");
    expect((await closed(UNLINKED, DROPPED)).meta).toBe("1 message could not be sent");
  });

  test("apps that cannot be read are not unread ones: the offer stands before the reason", async () => {
    const without = (await closed({ step: "start" }, QUIET, { state: "permission" })).meta;
    expect((await closed(UNLINKED, QUIET, { state: "permission" })).meta).toBe(`Connect your Telegram · ${without}`);
  });

  test("a link that ended says again, in both languages", async () => {
    const ended: ChatsState = { ...UNLINKED, ended: true };
    expect((await closed(ended, QUIET)).meta).toStartWith("Connect Telegram again · ");
    setCurrentLang("id");
    expect((await closed(ended, QUIET)).meta).toStartWith("Hubungkan Telegram lagi · ");
    expect((await closed(UNLINKED, QUIET)).meta).toStartWith("Hubungkan Telegram Anda · ");
  });

  test("in every other state the line is as it was", async () => {
    const others: (ChatsState | null)[] = [{ step: "connecting" }, { step: "scan", url: "tg://login", until: 0 }, { step: "trouble", why: "offline", until: null, linked: false }, null];
    for (const state of others) expect((await closed(state, QUIET)).meta).toBe(widgetMeta(QUIET));
    expect((await closed({ step: "ready", me: { id: "9", name: "Me" }, chats: [], unread: 0, since: null }, QUIET)).meta).not.toContain("Connect");
  });
});
