import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TgHistoryItem, TgHistoryPage } from "../src/telegram/telegram.verbs.types.ts";
import { TELEGRAM_WIDGET_SHOWN, TelegramWidgetView } from "../src/web/components/workspace.dock.telegram.tsx";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";

// test-only fixtures
const msg = (id: number, over: Partial<TgHistoryItem> = {}): TgHistoryItem => ({
  id, at: new Date(2026, 11, 19, 10, id).toISOString(), from: id % 2 ? "owner" : "bot", kind: "message", text: `message ${id}`, replyTo: null, media: null, buttons: [], forwarded: false, viaDashboard: false, status: id % 2 ? "received" : "sent", ...over,
});
const page = (over: Partial<TgHistoryPage> = {}): TgHistoryPage => ({ messages: [], more: false, queued: [], linked: true, bot: { name: "Bot", username: "bot" }, ...over });
const view = (p: TgHistoryPage | null, error: string | null = null) => renderToStaticMarkup(createElement(TelegramWidgetView, { page: p, error, onRetry: () => {} }));

describe("the Telegram widget", () => {
  test("joins the registry after Manager chats, titled Telegram", () => {
    expect(DOCK_CARD_IDS.indexOf("telegram")).toBe(DOCK_CARD_IDS.indexOf("threads") + 1);
    expect(DOCK_CARD_TITLES.telegram).toBe("Telegram");
  });

  test("shows the last 3 messages as small two-line bubbles, media as a label, then See all", () => {
    const out = view(page({ messages: [msg(1), msg(2), msg(3), msg(4, { text: "", media: { type: "video", name: "", bytes: 1, file: "4.mp4" } })] }));
    expect(TELEGRAM_WIDGET_SHOWN).toBe(3);
    expect(out).not.toContain("message 1");
    expect(out).toContain("message 2");
    expect(out).toContain("message 3");
    expect(out).toContain(">Video</p>");
    expect(out).not.toContain("<video");
    expect(out).toContain("line-clamp-2");
    expect(out).toContain('href="#/telegram"');
    expect(out).toMatch(/href="#\/telegram"[^>]*>See all</);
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
