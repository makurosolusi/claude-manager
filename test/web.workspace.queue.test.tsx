import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { sendWorkspaceMessage } from "../src/web/lib/workspace.client.ts";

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
  });

  test("Send now is offered only while working and only when a handler exists", () => {
    expect(composer({ working: false })).not.toContain("Send now");
    expect(composer({ onSendNow: undefined })).not.toContain("Send now");
  });

  test("a blocked composer still refuses to send while working", () => {
    expect(sendDisabled(composer({ blockedReason: "read-only" }))).toBe(true);
  });
});

describe("sending while the manager works", () => {
  async function post(run: () => Promise<unknown>): Promise<Record<string, unknown>> {
    const real = globalThis.fetch;
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ token: "t" });
      body = JSON.parse(String(init?.body));
      return Response.json({ accepted: true });
    }) as never;
    try {
      await run();
      return body;
    } finally {
      globalThis.fetch = real;
    }
  }

  test("Send now asks the host to interrupt first; a plain send does not", async () => {
    expect(await post(() => sendWorkspaceMessage("m1", "hi", undefined, true))).toMatchObject({ text: "hi", now: true });
    expect(await post(() => sendWorkspaceMessage("m1", "hi"))).not.toHaveProperty("now");
  });
});
