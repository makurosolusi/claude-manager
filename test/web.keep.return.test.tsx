// T-1774: a chat shown again runs its effects anew; what he picked, typed or removed there stays.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Activity, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { useActiveData, type ActiveData } from "../src/web/components/workspace.active.data.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { useChatDraft } from "../src/web/lib/chat.draft.use.ts";
import { chatDraftKey, saveDraft } from "../src/web/lib/chat.draft.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { handDraft } from "../src/web/lib/workspace.draft.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const ID = "m1";
let events: object[] = [];
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  if (url.pathname === "/api/session") return Response.json({ token: "t", write: true });
  if ((init?.method ?? "GET") !== "GET") return Response.json({ applied: "now" });
  if (url.pathname === `/api/managers/${ID}`)
    return Response.json({
      manager: { id: ID, pid: 1, status: "waiting", agent: "claude", cwd: "/work", restarts: [], createdAt: "2026-12-01T00:00:00.000Z", mode: "chat", name: "Shop" },
      health: [], approvals: [], events, workers: [],
    });
  if (/approvals|requests/.test(url.pathname)) return Response.json({ items: [], requests: [] });
  return Response.json({ error: "not in this test" }, { status: 500 });
}) as unknown as typeof fetch;

const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, location: Object.getOwnPropertyDescriptor(globalThis, "location"), storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage") };
let restore = () => {};
const saved = new Map<string, string>();
beforeAll(() => {
  restore = installTinyDom();
  globalThis.fetch = fakeFetch;
  globalThis.WebSocket = class { onopen = null; onmessage = null; onclose = null; readyState = 1; send() {} close() {} } as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, "location", { value: { protocol: "http:", host: "localhost", hash: "" }, configurable: true });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k), key: () => null, length: 0 } });
});
afterAll(async () => {
  await Bun.sleep(20);
  resetSession();
  globalThis.fetch = real.fetch;
  globalThis.WebSocket = real.WebSocket;
  if (real.location) Object.defineProperty(globalThis, "location", real.location);
  else delete (globalThis as { location?: unknown }).location;
  if (real.storage) Object.defineProperty(globalThis, "localStorage", real.storage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
  restore();
});

let root: Root;
beforeEach(() => {
  closeManagersSocket();
  resetStore();
  saved.clear();
  events = [{ type: "user", uuid: "u1", text: "turn 1" }];
  root = createRoot(tinyBox());
});
afterEach(async () => {
  flushSync(() => root.unmount());
  closeManagersSocket();
  await Bun.sleep(5);
});

const settle = () => Bun.sleep(40);
const changes = { entries: [], byTurn: () => undefined, upsert: () => {} } as never;
let data: ActiveData;
function Chat() {
  data = useActiveData({ id: ID, root: undefined, changes, onOpenChanges: () => {}, filesRev: "" });
  return null;
}
const page = <Chat />;
const show = async (mode: "visible" | "hidden") => {
  flushSync(() => root.render(<Activity mode={mode}>{page}</Activity>));
  await settle();
};
const leave = () => show("hidden");
const back = () => show("visible");

/** Puts a message box holding `value` on the tiny page; returns what takes it away. */
function messageBox(value: string): () => void {
  const get = document.getElementById;
  document.getElementById = () => ({ value, focus() {} }) as unknown as HTMLElement;
  return () => { document.getElementById = get; };
}

describe("a chat shown again", () => {
  test("keeps the mode he picked", async () => {
    await back();
    data.modePick.change("plan");
    await settle();
    expect(data.modePick.mode).toBe("plan");
    await leave();
    await back();
    expect(data.modePick.mode).toBe("plan");
  });

  test("a message handed to it while away is put in front of what he typed, not dropped", async () => {
    handDraft(ID, { text: "first", images: [] });
    await back();
    const first = data.fill!;
    await leave();
    handDraft(ID, { text: "second", images: [] });
    await back();
    expect(data.fill).toEqual({ text: "second", n: first.n + 1, prefix: true, gap: "\n" });
  });

  for (const [typed, filled] of [["send me\nand this too", "and this too"], ["send me", ""], ["I rewrote it", undefined]] as const) {
    test(`the unsent message arrived while away, box holds ${JSON.stringify(typed)}`, async () => {
      await back();
      data.setUnsent({ uuid: "u2", text: "send me" });
      await settle();
      const unbox = messageBox(typed);
      await leave();
      events = [...events, { type: "user", uuid: "u2", text: "send me" }];
      await back();
      unbox();
      expect(data.unsent).toBeNull();
      expect(data.fill?.text).toBe(filled);
    });
  }
});

test("a draft's pictures are put back once, not again each time the page shows", async () => {
  saveDraft(chatDraftKey("c9"), "text", [{ id: "11111111-1111-1111-1111-111111111111", name: "a.png" }]);
  let restores = 0;
  const attach = { items: [], restore: () => { restores++; return 0; } };
  function Box() {
    useChatDraft(chatDraftKey("c9"), "text", attach);
    return null;
  }
  const box = <Box />;
  for (const mode of ["visible", "hidden", "visible"] as const) {
    flushSync(() => root.render(<Activity mode={mode}>{box}</Activity>));
    await settle();
  }
  expect(restores).toBe(1);
});

// T-2760: a call that could not be sent from another page says "your words are kept in the chat box"; the box behind it stays mounted.
test("words left in the draft while the box was hidden are in the box when it shows again, after his own and once", async () => {
  const key = chatDraftKey("c8");
  const attach = { items: [], restore: () => 0 };
  const got: string[] = [];
  function Box() {
    const [text, setText] = useState("mine");
    got.push(text);
    useChatDraft(key, text, attach, [], (words) => setText((cur) => `${cur}\n\n${words}`));
    return null;
  }
  const box = <Box />;
  const show = async (mode: "visible" | "hidden") => { flushSync(() => root.render(<Activity mode={mode}>{box}</Activity>)); await settle(); };
  await show("visible");
  await show("hidden");
  expect(JSON.parse(saved.get("cm.draft." + key)!).text).toBe("mine");
  saveDraft(key, "mine\n\nCheck the plan.", []);
  await show("visible");
  expect(got.at(-1)).toBe("mine\n\nCheck the plan.");
  await show("hidden");
  expect(JSON.parse(saved.get("cm.draft." + key)!).text).toBe("mine\n\nCheck the plan.");
  await show("visible");
  expect(got.at(-1)).toBe("mine\n\nCheck the plan.");
});
