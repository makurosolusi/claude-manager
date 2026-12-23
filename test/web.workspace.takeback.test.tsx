// E13 and E14 on the page: a message that waits can be changed or taken back; one that could not leave stays in the box until one press.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { QueuedLine } from "../src/web/components/workspace.queue.tsx";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { loadUnsent, saveUnsent, uuidFor } from "../src/web/lib/workspace.unsent.ts";

const noop = () => {};
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const buttons = (h: string) => [...h.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]);
const line = (message: object, o: object = {}) => renderToStaticMarkup(createElement(QueuedLine, { message, running: true, name: "Kambing", onTakeBack: noop, onEdit: noop, onDismiss: noop, ...o } as never));

describe("E13: the line under a waiting message", () => {
  test("Change and Take back while it waits; nothing to press before it is accepted, when nothing runs or without his right", () => {
    expect(buttons(line({ uuid: "u" }))).toEqual(["Change", "Take back"]);
    expect(buttons(line({}))).toEqual([]);
    expect(buttons(line({ uuid: "u" }, { running: false }))).toEqual([]);
    expect(buttons(line({ uuid: "u" }, { onTakeBack: undefined }))).toEqual([]);
    expect(line({ uuid: "u", back: "asking" }).match(/disabled=""/g)).toHaveLength(2);
  });
  test("each outcome says what is true", () => {
    expect(text(line({ uuid: "u", back: "read" }))).toBe("It was read already.");
    expect(text(line({ uuid: "u", back: "done" }))).toBe("Taken back. Kambing never read it. Put it in the box Dismiss");
    expect(text(line({ uuid: "u", back: "failed" }))).toBe("No answer. It may still be waiting. Change Take back");
  });
});

describe("E13: asking for it back", () => {
  const probe = async (...args: string[]) => {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "take.back.probe.ts"), ...args], { stdout: "pipe", stderr: "inherit" });
    return JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1)!) as Record<string, unknown>;
  };
  const his = { text: "wrong words", images: [{ id: "p1", name: "a.png" }], uuid: expect.any(String) };
  test("gone: its words and picture can go into the box, and a double press asks once", async () => {
    expect(await probe("yes")).toMatchObject({ gone: true, early: null, states: ["asking", "done"], taken: his, left: 0, uuids: 1, sends: 1, asks: 1 });
  });
  test("read already: it stays in the chat and nothing goes into the box", async () => {
    expect(await probe("read")).toMatchObject({ gone: false, states: ["asking", "read"], taken: null, left: 1, sends: 1 });
  });
  test("nobody answers: neither is said, and asking again works", async () => {
    expect(await probe("lost")).toMatchObject({ gone: true, states: ["asking", "failed", "asking", "done"], taken: his, sends: 1, asks: 5 });
  });
  test("E14: a message tried before goes out under the same id", async () => {
    expect(await probe("yes", "00000000-0000-4000-8000-000000000001")).toMatchObject({ uuid: "00000000-0000-4000-8000-000000000001", uuids: 1 });
  });
});

describe("E14: not sent yet", () => {
  const attach = { items: [], notice: null, add: async () => {}, remove: noop, clear: noop, uploading: false, failed: false, restore: () => 0 };
  const map = new Map<string, string>();
  const box = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), key: (i: number) => [...map.keys()][i] ?? null, get length() { return map.size; } };
  const composer = (words: string, unsent?: object) => {
    map.set("cm.draft.chat:m1", JSON.stringify({ text: words, images: [], at: Date.now() }));
    const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { value: box, configurable: true });
    try {
      return renderToStaticMarkup(createElement(WorkspaceComposer, { onSend: noop, working: false, onStop: noop, onNewChat: noop, meta: EMPTY_META, attach, placeholder: "Reply", draftKey: "chat:m1", unsent } as never));
    } finally {
      if (had) Object.defineProperty(globalThis, "localStorage", had); else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  };
  test("the words stay with their mark; one press is offered only once Claude runs again", () => {
    expect(composer("build it", { ready: false, gone: noop })).toContain("Not sent yet");
    expect(buttons(composer("build it", { ready: false, gone: noop }))).not.toContain("Send");
    const ready = composer("build it", { ready: true, gone: noop });
    expect(ready).toContain("Not sent yet. Send it now?");
    expect(buttons(ready)).toContain("Send");
    expect(ready).toContain("build it");
    expect(composer("build it")).not.toContain("Not sent yet");
    expect(composer("", { ready: true, gone: noop })).not.toContain("Not sent yet");
  });
  test("the mark survives a reload; the same words keep their id, other words get a new one", () => {
    saveUnsent("m1", { uuid: "u1", text: "build it" }, box);
    expect(loadUnsent("m1", box)).toEqual({ uuid: "u1", text: "build it" });
    expect(loadUnsent("m2", box)).toBeNull();
    expect(uuidFor(loadUnsent("m1", box), "build it")).toBe("u1");
    expect(uuidFor(loadUnsent("m1", box), "build that")).toBeUndefined();
    saveUnsent("m1", null, box);
    expect(loadUnsent("m1", box)).toBeNull();
    map.set("cm.unsent.m1", "{broken");
    expect(loadUnsent("m1", box)).toBeNull();
  });
});
