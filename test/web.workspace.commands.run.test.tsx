import { afterEach, describe, expect, test } from "bun:test";
import { openOption } from "../src/web/components/workspace.composer.menu.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { sendEffort } from "../src/web/lib/workspace.effort.ts";
import { liveHandlers, newChatHandlers, type LiveDeeds } from "../src/web/lib/workspace.commands.run.ts";
import type { Done } from "../src/web/lib/workspace.commands.ts";

// T-2054: what a typed command does to a chat, and what it says about it.

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Every POST waits until the test answers it. */
function held() {
  const posts: { url: string; answer: (status: number, body: unknown) => void }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return reply(200, { token: "tok" });
    return new Promise<Response>((done) => posts.push({ url, answer: (status, body) => done(reply(status, body)) }));
  }) as unknown as typeof fetch;
  return posts;
}

function live(over: Partial<LiveDeeds> = {}) {
  const calls: unknown[] = [];
  const note = (call: unknown[], r: Done = { ok: true }) => { calls.push(call); return Promise.resolve(r); };
  const handlers = liveHandlers({
    id: "a", rootId: "r", readOnly: false, central: false, paused: false,
    setModel: (m) => note(["model", m]), setEffort: (l) => note(["effort", l]), setPlan: () => note(["plan"]), openOverview: () => calls.push(["status"]),
    ...over,
  });
  return { handlers, calls };
}

describe("a live chat", () => {
  test("model, effort, plan and status reach the chat's own setters", async () => {
    const { handlers, calls } = live();
    for (const [deed, value] of [["model", "haiku"], ["effort", "high"], ["plan", null], ["status", null]] as const) {
      expect(await handlers[deed]!(value)).toEqual({ ok: true });
    }
    expect(calls).toEqual([["model", "haiku"], ["effort", "high"], ["plan"], ["status"]]);
  });

  test("a failure is handed back with its reason, and a paused chat does not turn it into a confirmation", async () => {
    const { handlers } = live({ paused: true, setEffort: async () => ({ ok: false, why: "no" }) });
    expect(await handlers.effort!("high")).toEqual({ ok: false, why: "no" });
  });

  test("a paused chat says the value applies when it starts again", async () => {
    const r = await live({ paused: true }).handlers.model!(null);
    expect(r).toEqual({ ok: true, say: "Saved. It applies when this chat starts again." });
  });

  test("read-only changes nothing but still opens the overview", async () => {
    const { handlers, calls } = live({ readOnly: true });
    expect(await handlers.model!("haiku")).toMatchObject({ ok: false });
    expect(await handlers.rename!("x")).toMatchObject({ ok: false });
    await handlers.status!(null);
    expect(calls).toEqual([["status"]]);
  });

  test("Central cannot be renamed", () => {
    expect(live({ central: true }).handlers.rename).toBeUndefined();
  });

  test("rename: no name is refused without a POST", async () => {
    const posts = held();
    expect(await live().handlers.rename!("   ")).toEqual({ ok: false, why: "Write the new name after /rename." });
    expect(posts).toHaveLength(0);
  });

  test("rename: confirmed only after the host answered, and a second one meanwhile is refused", async () => {
    const posts = held();
    const { handlers } = live();
    let answered = false;
    const first = handlers.rename!(" New name ").then((r) => { answered = true; return r; });
    await Bun.sleep(5);
    expect(answered).toBe(false);
    expect(await handlers.rename!("Other")).toMatchObject({ ok: false });
    expect(posts).toHaveLength(1);
    posts[0]!.answer(200, {});
    expect(await first).toEqual({ ok: true, say: 'Chat renamed to "New name".' });
  });

  test("effort: a second pick on the way is refused, and a typed one shows nothing before the answer", async () => {
    const posts = held();
    const seen: unknown[] = [];
    const first = sendEffort("a", "high", true, (p) => seen.push(p), false);
    await Bun.sleep(5);
    expect(await sendEffort("a", "low", true, () => {}, false)).toMatchObject({ ok: false });
    expect(posts).toHaveLength(1);
    expect(seen).toEqual([{ shown: null, busy: true, error: null, note: null }]);
    posts[0]!.answer(409, { error: "x" });
    expect(await first).toMatchObject({ ok: false });
    expect(seen.at(-1)).toMatchObject({ busy: false, error: null });
  });
});

test("a new chat sets what it starts with, and has no rename or status", async () => {
  const got: unknown[] = [];
  const handlers = newChatHandlers({ rootId: "r", readOnly: false, setModel: (m) => got.push(m), setEffort: (l) => got.push(l), setPlan: () => got.push("plan") });
  await handlers.model!("haiku");
  await handlers.effort!(null);
  await handlers.plan!(null);
  expect(got).toEqual(["haiku", undefined, "plan"]);
  expect([handlers.rename, handlers.status]).toEqual([undefined, undefined]);
});

test("openOption opens the picker of the given box only", () => {
  const clicked: string[] = [];
  const box = (name: string) => ({ querySelector: (s: string) => (s === '[data-chat-option="effort"]' ? { focus: () => {}, click: () => clicked.push(name) } : null) }) as unknown as ParentNode;
  box("other");
  expect(openOption(box("mine"), "effort")).toBe(true);
  expect(openOption(box("mine"), "model")).toBe(false);
  expect(openOption(null, "effort")).toBe(false);
  expect(clicked).toEqual(["mine"]);
});
