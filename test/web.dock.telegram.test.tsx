import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TgHistoryItem, TgHistoryPage } from "../src/telegram/telegram.verbs.types.ts";
import { TELEGRAM_WIDGET_SHOWN, TelegramWidgetView, unsent, UnsentView } from "../src/web/components/workspace.dock.telegram.tsx";

// test-only fixtures
const msg = (id: number, over: Partial<TgHistoryItem> = {}): TgHistoryItem => ({
  id, at: new Date(2026, 11, 19, 10, id).toISOString(), from: id % 2 ? "owner" : "bot", kind: "message", text: `message ${id}`, replyTo: null, media: null, buttons: [], forwarded: false, viaDashboard: false, status: id % 2 ? "received" : "sent", ...over,
});
const page = (over: Partial<TgHistoryPage> = {}): TgHistoryPage => ({ messages: [], more: false, queued: [], linked: true, bot: { name: "Bot", username: "bot" }, ...over });
const view = (p: TgHistoryPage | null, error: string | null = null) => renderToStaticMarkup(createElement(TelegramWidgetView, { page: p, error, onRetry: () => {} }));

describe("the Telegram widget", () => {
  test("has something to say only when a message of the last day could not be sent", () => {
    const now = new Date(2026, 11, 19, 12).getTime();
    const p = page({ messages: [msg(1), msg(2), msg(4, { status: "dropped", text: "The report" }), msg(6, { status: "dropped", at: new Date(2026, 11, 17).toISOString() })] });
    const rows = unsent(p, now);
    expect(rows.map((m) => m.id)).toEqual([4]);
    expect(unsent(page({ messages: [msg(1), msg(2)] }), now)).toEqual([]);
    expect(unsent(null, now)).toEqual([]);
    const out = renderToStaticMarkup(createElement(UnsentView, { rows }));
    expect(out).toContain("1 message could not be sent");
    expect(out).toContain("The report");
    expect(out).toMatch(/href="#\/inbox\?c=telegram"[^>]*>Open Telegram</);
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
