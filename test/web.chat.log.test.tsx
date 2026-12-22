import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatBubble, type ChatBubbleProps } from "../src/web/components/chat.bubble.tsx";
import { ChatLog, foldNotices } from "../src/web/components/chat.log.tsx";
import { TelegramChat } from "../src/web/components/telegram.chat.tsx";
import { groupRuns, type ChatMsg } from "../src/web/lib/telegram.history.client.ts";

// test-only fixtures: local-time stamps
const at = (h: number, mi = 0) => new Date(2026, 11, 19, h, mi).toISOString();
const NOW = Date.parse(at(15));
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const bubble = (over: Partial<ChatBubbleProps> = {}) =>
  html(createElement(ChatBubble, { side: "theirs", text: "hi", at: at(10), tight: false, tail: true, ...over }));
const msg = (id: number, over: Partial<ChatMsg> = {}): ChatMsg => ({
  id, at: at(10, id), from: "bot", kind: "message", text: "ini test job", replyTo: null, media: null, buttons: [], forwarded: false, viaDashboard: false, status: "sent", ...over,
});

/** Text a stranger could send to make the reader's browser fetch or run something. */
const HOSTILE = [
  "![pixel](https://evil.example/p.png)", '<img src="https://evil.example/q.png" onerror="alert(1)">', '<iframe src="https://evil.example"></iframe>',
  "[click](https://evil.example/c)", "<script>alert(1)</script>", '```\n<img src="https://evil.example/r.png">\n```',
].join("\n");

describe("ChatBubble", () => {
  test("renders markdown instead of showing the marks, and keeps the line breaks", () => {
    const out = bubble({ text: "open **Inbox**\nthen `Messages`\n\n- one\n- two" });
    expect(out).toContain("<strong>Inbox</strong>");
    expect(out).not.toContain("**");
    expect(out).toContain("<code");
    expect(out.match(/<li/g)).toHaveLength(3); // the row and two items
    expect(out).toMatch(/<\/strong><\/p><p>then /);
  });

  test("outside text: no image, frame, script or link element, so nothing is requested", () => {
    const out = bubble({ text: HOSTILE });
    expect(out).not.toMatch(/<(img|iframe|script|a|link|video|object|embed)[\s>]/);
    expect(out).not.toMatch(/<[^>]*\s(src|href|srcset)=/);
    expect(out).toContain("&lt;img src=");
    expect(out).toContain("(https://evil.example/c)");
  });

  test("trusted text has clickable links, still without images", () => {
    const out = bubble({ text: HOSTILE, trusted: true });
    expect(out).toContain('href="https://evil.example/c"');
    expect(out).not.toMatch(/<(img|iframe|script)[\s>]/);
  });

  test("name and initial on the first of a run only; an animal face when there is one", () => {
    const first = bubble({ name: "rusa" });
    expect(first).toContain(">rusa</p>");
    expect(first).toContain(">R</span>");
    const next = bubble({ name: "rusa", tight: true });
    expect(next).not.toContain(">rusa</p>");
    expect(next).not.toContain(">R</span>");
    expect(bubble({ name: "kambing", animal: "kambing" })).toContain('data-animal="kambing"');
  });

  test("ticks carry a text label; the automatic tag and the action slot sit where asked", () => {
    for (const [status, label] of [["waiting", "Waiting to send"], ["sent", "Sent"], ["received", "Received here"]] as const) {
      expect(bubble({ side: "mine", status })).toContain(`aria-label="${label}"`);
    }
    expect(bubble({ side: "mine", status: "failed" })).toContain("Not sent");
    expect(bubble({ automatic: true })).toContain("Automatic reply");
    expect(bubble()).not.toContain("Automatic reply");
    const carded = bubble({ action: createElement("button", null, "Yes, do it") });
    expect(carded.indexOf("Yes, do it")).toBeGreaterThan(carded.indexOf("</time>"));
  });
});

describe("repeated notices", () => {
  const rows = (msgs: ChatMsg[]) => groupRuns(msgs, NOW)[0]!.rows;
  const key = (m: ChatMsg) => (m.from === "bot" ? m.text : null);

  test("identical ones in a row fold into the last, keeping the run's shape; others do not", () => {
    const folded = foldNotices(rows([msg(1), msg(2), msg(3), msg(4, { text: "done" }), msg(5)]), key, new Set());
    expect(folded.map((r) => [r.msg.id, r.count, r.tight, r.tail])).toEqual([[3, 3, false, false], [4, 1, true, false], [5, 1, true, true]]);
    expect(folded[0]!.ids).toEqual([1, 2, 3]);
  });

  test("opened, every one shows and the last holds the toggle", () => {
    const open = foldNotices(rows([msg(1), msg(2), msg(3)]), key, new Set([1]));
    expect(open.map((r) => [r.msg.id, r.count, r.open])).toEqual([[1, 1, true], [2, 1, true], [3, 3, true]]);
  });

  test("Telegram shows one bubble with a count that opens", () => {
    const out = html(createElement(TelegramChat, { rows: [msg(1), msg(2), msg(3)], now: NOW, q: "", more: false, older: false, full: false, onOlder: () => {} }));
    expect(out.match(/ini test job/g)).toHaveLength(1);
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain("Show 3 identical messages");
  });
});

describe("ChatLog", () => {
  test("any sender type: a labelled log that fills the height, runs by the caller's sender", () => {
    const rows = [{ id: "a", at: at(9), who: "x" }, { id: "b", at: at(9, 1), who: "y" }];
    const out = html(createElement(ChatLog<(typeof rows)[number]>, {
      rows, now: NOW, label: "Conversation with rusa", senderOf: (r) => r.who, more: false, older: false, onOlder: () => {},
      renderRow: (r, run) => createElement("li", { key: r.id }, `${r.id}:${run.tight}`),
    }));
    expect(out).toContain('aria-label="Conversation with rusa"');
    expect(out).toContain("min-h-full");
    expect(out).toContain("a:false");
    expect(out).toContain("b:false");
  });
});
