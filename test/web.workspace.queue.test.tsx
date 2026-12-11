import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueuedMessages } from "../src/web/components/workspace.queued.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { changeQueued, sendWorkspaceMessage } from "../src/web/lib/workspace.client.ts";

// test-only fixtures
const noop = () => {};
const done = { key: "a", name: "a.png", image: false, status: "done" as const, progress: 100, id: "f1" };
const attach = { items: [done], notice: null, add: async () => {}, remove: noop, clear: noop, uploading: false, failed: false };
const composer = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(WorkspaceComposer, {
  onSend: noop, onSendNow: noop, working: true, onStop: noop, onNewChat: noop, meta: EMPTY_META, attach, placeholder: "Reply", ...over,
} as never));
const sendDisabled = (html: string) => /<button[^>]*aria-label="Send message"[^>]*disabled=""/.test(html);

describe("composer while the manager works", () => {
  test("Send is enabled and Stop and Send now sit beside it", () => {
    const html = composer();
    expect(sendDisabled(html)).toBe(false);
    expect(html).toContain('aria-label="Stop"');
    expect(html).toContain("Send now");
    expect(html).toContain("to queue");
  });

  test("Send now is offered only while working and only when a handler exists", () => {
    expect(composer({ working: false })).not.toContain("Send now");
    expect(composer({ onSendNow: undefined })).not.toContain("Send now");
  });

  test("a blocked composer still refuses to send while working", () => {
    expect(sendDisabled(composer({ blockedReason: "read-only" }))).toBe(true);
  });
});

describe("queued messages", () => {
  const items = [{ uuid: "u1", text: "check the logs", by: "loopback", at: "2026-12-11T10:00:00Z" }];
  const html = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(QueuedMessages, { managerId: "m1", items, name: "Max", readOnly: false, ...over } as never));

  test("each shows its text, the label with the manager's name, and Edit and Cancel", () => {
    const out = html();
    expect(out).toContain("check the logs");
    expect(out).toContain("Queued — Max will read it as soon as it can");
    expect(out).toContain("Edit");
    expect(out).toContain("Cancel");
  });

  test("a read-only dashboard shows them without Edit or Cancel; none shows nothing", () => {
    expect(html({ readOnly: true })).not.toContain("Cancel");
    expect(html({ items: [] })).toBe("");
  });
});

describe("queue client calls", () => {
  async function posts<T>(run: () => Promise<T>, reply: unknown): Promise<{ out: T; sent: { url: string; body: Record<string, unknown> }[] }> {
    const real = globalThis.fetch;
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ token: "t" });
      sent.push({ url, body: JSON.parse(String(init?.body)) });
      return Response.json(reply);
    }) as never;
    try {
      return { out: await run(), sent };
    } finally {
      globalThis.fetch = real;
    }
  }

  test("a held message reports queued under the uuid the caller chose; now is sent only when set", async () => {
    const { out, sent } = await posts(() => sendWorkspaceMessage("m1", "hi", undefined, { uuid: "fixed", now: true }), { accepted: true, queued: true });
    expect(out).toEqual({ uuid: "fixed", queued: true });
    expect(sent[0]!.body).toEqual({ text: "hi", uuid: "fixed", now: true });
    const plain = await posts(() => sendWorkspaceMessage("m1", "hi"), { accepted: true });
    expect(plain.out.queued).toBe(false);
    expect(plain.sent[0]!.body).not.toHaveProperty("now");
  });

  test("edit posts the new text, cancel posts only the uuid", async () => {
    const edit = await posts(() => changeQueued("m1", "u1", "better"), { queue: [] });
    expect([edit.sent[0]!.url, edit.sent[0]!.body]).toEqual(["/api/managers/m1/queue", { op: "edit", uuid: "u1", text: "better" }]);
    const cancel = await posts(() => changeQueued("m1", "u1", null), { queue: [] });
    expect(cancel.sent[0]!.body).toEqual({ op: "cancel", uuid: "u1" });
  });
});
