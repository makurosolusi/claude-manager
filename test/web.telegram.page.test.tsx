import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TgHistoryPage } from "../src/telegram/telegram.verbs.types.ts";
import { TelegramBubble, TgMedia } from "../src/web/components/telegram.bubble.tsx";
import { TelegramChat } from "../src/web/components/telegram.chat.tsx";
import { TelegramComposer } from "../src/web/components/telegram.composer.tsx";
import { inboxPartHref } from "../src/web/lib/shell.routes.ts";
import { LIST_MAX, type ChatMsg } from "../src/web/lib/telegram.history.client.ts";
import { TELEGRAM_SETTINGS_HREF, TelegramView, TgEmpty, TgFooter, tgStatus } from "../src/web/pages/telegram.page.tsx";
import { hold, resetStore } from "../src/web/lib/api.store.ts";

// test-only fixtures: local-time stamps
const at = (d: number, h: number, mi = 0) => new Date(2026, 11, d, h, mi).toISOString();
const NOW = Date.parse(at(19, 15));
const msg = (id: number, over: Partial<ChatMsg> = {}): ChatMsg => ({
  id, at: at(19, 10, id), from: "owner", kind: "message", text: `text ${id}`, replyTo: null, media: null, buttons: [], forwarded: false, viaDashboard: false, status: "received", ...over,
});
const page = (over: Partial<TgHistoryPage> = {}): TgHistoryPage => ({ messages: [], more: false, queued: [], linked: true, bot: { name: "Bot", username: "bot" }, ...over });
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const bubble = (m: ChatMsg, extra: { tail?: boolean; q?: string } = {}) => html(createElement(TelegramBubble, { msg: m, tight: false, tail: extra.tail ?? true, q: extra.q }));
const chat = (rows: ChatMsg[], over: { more?: boolean; full?: boolean; q?: string } = {}) =>
  html(createElement(TelegramChat, { rows, now: NOW, q: over.q ?? "", more: over.more ?? false, older: false, full: over.full ?? false, onOlder: () => {} }));
const noop = () => {};
const empty = (p: TgHistoryPage | null, over: { rows?: number; q?: string; error?: string | null } = {}) =>
  html(createElement(TgEmpty, { page: p, rows: over.rows ?? 0, q: over.q ?? "", error: over.error ?? null, onRetry: noop, onClear: noop }));

test("the status line: a pulsing radio while listening, a still wifi-off when not linked", () => {
  const header = (linked: boolean) => {
    resetStore();
    hold("page:telegram.history?limit=50&q=", { page: page({ linked }), messages: [] });
    return html(createElement(TelegramView)).match(/<header.*?<\/header>/)![0];
  };
  try {
    expect(header(true)).toMatch(/lucide-radio [^"]*text-tone-success-fg motion-safe:animate-pulse[^>]*>.*?<span class="truncate">Linked · listening/);
    const off = header(false);
    expect(off).toMatch(/lucide-wifi-off [^"]*text-tone-neutral-fg"[^>]*>.*?<span class="truncate">Not linked/);
    expect(off).not.toContain("animate-pulse");
  } finally {
    resetStore();
  }
});

test("Telegram is a conversation of the Inbox", () => {
  expect(inboxPartHref("/telegram")).toBe("#/inbox?c=telegram");
});

describe("Telegram bubbles", () => {
  test("the owner's sit right in the accent colour, the bot's left on a card; the tail rounds the corner on the sender's side", () => {
    const own = bubble(msg(1));
    expect(own).toContain("justify-end");
    expect(own).toContain("bg-primary text-primary-foreground");
    expect(own).toContain("rounded-br-md");
    const bot = bubble(msg(2, { from: "bot", status: "sent" }));
    expect(bot).toContain("justify-start");
    expect(bot).toContain("bg-card");
    expect(bot).toContain("rounded-bl-md");
    expect(bubble(msg(3), { tail: false })).not.toContain("rounded-br-md");
  });

  test("ticks: owner received here; bot clock while queued, sent tick, red Not sent when dropped; dashboard notes say so", () => {
    expect(bubble(msg(1))).toContain('aria-label="Received here"');
    expect(bubble(msg(2, { from: "bot", status: "queued" }))).toContain('aria-label="Waiting to send"');
    const note = bubble(msg(3, { from: "bot", status: "sent", viaDashboard: true }));
    expect(note).toContain('aria-label="Sent"');
    expect(note).toContain("from dashboard");
    const dropped = bubble(msg(4, { from: "bot", status: "dropped" }));
    expect(dropped).toContain("Not sent");
    expect(dropped).toContain("bg-tone-danger-bg");
    expect(bubble(msg(5))).toContain(">10:05</time>");
  });

  test("a reply quote shows who and one clamped line; forwarded, buttons and search marks show; long words wrap", () => {
    const out = bubble(msg(6, { from: "bot", status: "sent", forwarded: true, buttons: ["Approve"], replyTo: { id: 1, from: "owner", text: "Can you deploy?" }, text: `deploy ${"x".repeat(300)}` }), { q: "deploy" });
    expect(out).toContain("bg-current/10");
    expect(out).toContain(">You</span>");
    expect(out).toContain("line-clamp-1");
    expect(out).toContain("Forwarded");
    expect(out).toContain('title="Answer in Telegram"');
    expect(out).toContain("<mark");
    expect(out).toContain("[overflow-wrap:anywhere]");
    expect(out).toContain("max-w-[88%]");
  });

  test("media: photos lazy and open in a new tab, videos with controls, mp4 animations loop muted, files as a chip, not kept as a box", () => {
    const m = (type: "photo" | "video" | "animation" | "document", file: string | null, name = "") => html(createElement(TgMedia, { media: { type, name, bytes: 2048, file } }));
    expect(m("photo", "1.jpg")).toMatch(/<a href="\/api\/telegram\/media\/1\.jpg" target="_blank"[\s\S]*<img[^>]*loading="lazy"/);
    expect(m("video", "2.mp4")).toMatch(/<video[^>]*controls/);
    const anim = m("animation", "3.mp4");
    expect(anim).toContain("loop");
    expect(anim).toContain("autoPlay");
    expect(m("animation", "4.gif")).toContain("<img");
    expect(m("document", null, "report.pdf")).toContain("report.pdf");
    expect(m("document", null, "report.pdf")).toContain("2.0 KB");
    expect(m("photo", null)).toContain("Photo not kept");
  });
});

describe("Telegram chat list", () => {
  test("a log with sticky day pills: Yesterday, then Today", () => {
    const out = chat([msg(1, { at: at(18, 9) }), msg(2), msg(3, { from: "bot", status: "sent" })]);
    expect(out).toContain('role="log"');
    expect(out).toContain('aria-label="Telegram conversation"');
    expect(out.match(/sticky top-2/g)).toHaveLength(2);
    expect(out.indexOf(">Yesterday<")).toBeLessThan(out.indexOf(">Today<"));
  });

  test("Load older when the server has more; at the cap it points to search instead", () => {
    expect(chat([msg(1)], { more: true })).toContain("Load older");
    expect(chat([msg(1)])).not.toContain("Load older");
    const full = chat([msg(1)], { more: true, full: true });
    expect(full).not.toContain("Load older");
    expect(full).toContain(`Showing the latest ${LIST_MAX}`);
  });
});

describe("Telegram states and composer", () => {
  test("the status line follows the page", () => {
    expect(tgStatus(page()).text).toBe("Linked · listening");
    expect(tgStatus(page({ linked: false })).text).toBe("Not linked");
    expect(tgStatus(page({ hostDown: true })).text).toBe("Host stopped");
  });

  test("no composer until linked; unlinked with messages, one way to set it up", () => {
    const footer = (p: TgHistoryPage | null, rows = 0) => html(createElement(TgFooter, { page: p, rows, onSent: noop }));
    expect(footer(page())).toContain("<textarea");
    expect(footer(null)).toBe("");
    expect(footer(page({ linked: false }))).toBe("");
    expect(footer(page({ linked: false, hostDown: true }), 3)).toBe("");
    const kept = footer(page({ linked: false }), 3);
    expect(kept).not.toContain("<textarea");
    expect(kept).toContain("Set up Telegram");
    expect(empty(page({ linked: false }), { rows: 3 })).toBe(""); // the messages stay readable
  });

  test("each empty state has its one action", () => {
    const notLinked = empty(page({ linked: false }));
    expect(notLinked).toContain("Set up Telegram");
    expect(notLinked).toContain(`href="${TELEGRAM_SETTINGS_HREF.replaceAll("&", "&amp;")}"`);
    expect(empty(page())).toContain("Send /status to your bot.");
    expect(empty(page({ hostDown: true }))).toContain("Retry");
    expect(empty(page(), { q: "zzz" })).toContain("Clear search");
    expect(empty(null, { error: "boom" })).toContain("Try again");
    expect(empty(page(), { rows: 3 })).toBe("");
    expect(empty(null)).toBe("");
  });

  test("the composer is off with the reason shown, and on with the phone placeholder and a 44 px Send", () => {
    const off = html(createElement(TelegramComposer, { disabledReason: "Link Telegram in Settings to send notes.", onSent: noop }));
    expect(off).toMatch(/<textarea[^>]*disabled/);
    expect(off).toContain("Link Telegram in Settings to send notes.</p>");
    expect(off).toContain('placeholder="Message to your phone"');
    const on = html(createElement(TelegramComposer, { disabledReason: null, onSent: noop }));
    expect(on).not.toMatch(/<textarea[^>]*disabled=""/);
    expect(on).toContain('placeholder="Note to your phone (sent by the bot)"');
    expect(on).toContain("size-11");
  });
});
