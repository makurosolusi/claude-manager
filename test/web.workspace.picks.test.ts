import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { useModePick } from "../src/web/components/workspace.active.data.tsx";
import { pickErrors } from "../src/web/components/workspace.active.foot.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { useSessionSmart, type SessionSmart } from "../src/web/lib/smart.client.ts";
import { useEffortPick } from "../src/web/lib/workspace.effort.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// T-2053: a pick of the message box that fails, or is answered after he opened another chat.

let uninstall: () => void;
let root: Root | undefined;
const realFetch = globalThis.fetch;
beforeAll(() => { uninstall = installTinyDom(); });
// The scheduler may still have a turn queued, which needs the page.
afterAll(async () => { await Bun.sleep(20); uninstall(); });
afterEach(() => { flushSync(() => root?.unmount()); root = undefined; globalThis.fetch = realFetch; resetSession(); });

const settle = () => Bun.sleep(5);
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Every POST waits until the test answers it. */
function held(): ((status: number, body: unknown) => Promise<void>)[] {
  const waiting: ((status: number, body: unknown) => Promise<void>)[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    // Nothing else is read here: the budget the model hook also asks for stays unknown.
    if (init?.method !== "POST") return url === "/api/session" ? reply(200, { token: "tok" }) : reply(500, { error: "not in this test" });
    return new Promise<Response>((done) => waiting.push(async (status, body) => { done(reply(status, body)); await settle(); }));
  }) as unknown as typeof fetch;
  return waiting;
}
function mount<T>(use: (id: string) => T) {
  let seen!: T;
  const Probe = ({ id }: { id: string }) => { seen = use(id); return null; };
  root = createRoot(tinyBox());
  const show = async (id: string) => { flushSync(() => root!.render(createElement(Probe, { id }))); await settle(); };
  return { show, seen: () => seen };
}

const useEffortOf = (id: string) => useEffortPick({ id, pid: 1, effort: undefined, effortNow: undefined });
const idle = { picked: undefined, busy: false, note: null, error: null };

describe("another chat opened while a pick is on its way", () => {
  for (const [what, status, body] of [["done", 200, { manager: { effort: "max" }, applied: "next-start" }], ["refused", 409, { error: "x" }]] as const) {
    test(`effort, ${what}: the other chat shows nothing of it`, async () => {
      const posts = held();
      const h = mount(useEffortOf);
      await h.show("a");
      void h.seen().set("max", true);
      await settle();
      expect(h.seen()).toMatchObject({ picked: "max", busy: true });
      await h.show("b");
      expect(h.seen()).toMatchObject(idle);
      await posts[0]!(status, body);
      expect(h.seen()).toMatchObject(idle);
    });
  }

  test("effort: the first chat's answer does not touch the second chat's own pick", async () => {
    const posts = held();
    const h = mount(useEffortOf);
    await h.show("a");
    void h.seen().set("max", true);
    await settle();
    await h.show("b");
    void h.seen().set("low", true);
    await settle();
    await posts[0]!(409, { error: "x" });
    expect(h.seen()).toMatchObject({ picked: "low", busy: true, error: null });
  });

  test("model: neither busy nor the error shows in the other chat", async () => {
    const posts = held();
    const h = mount(useSessionSmart);
    await h.show("a");
    h.seen().onModel("haiku");
    await settle();
    expect(h.seen().modelBusy).toBe(true);
    await h.show("b");
    expect(h.seen()).toMatchObject({ modelBusy: false, modelError: null });
    await posts[0]!(409, { error: "x" });
    expect(h.seen()).toMatchObject({ modelBusy: false, modelError: null });
  });
});

test("effort of a stopped chat: his pick, not the level it ran last", async () => {
  const h = mount((id) => useEffortPick({ id, pid: null, effort: "low", effortNow: "xhigh" }));
  await h.show("a");
  expect(h.seen()).toMatchObject({ picked: "low", now: "low" });
});

test("several picks failed: Dismiss clears the one that shows, then the next one shows", () => {
  const errors: Record<string, string | null> = { mode: "mode no", effort: "effort no", model: "x" };
  const of = (k: string) => ({ error: errors[k]!, clearError: () => { errors[k] = null; } });
  const strip = (covered = false) => pickErrors(of("mode"), of("effort"), { modelError: errors.model!, clearModelError: of("model").clearError }, covered);
  strip(true).onDismissModeError(); // the strip shows another error
  const seen: (string | null)[] = [];
  for (let i = 0; i < 4; i++) { seen.push(strip().modeError); strip().onDismissModeError(); }
  expect(seen).toEqual(["mode no", "effort no", "Model was not changed: x", null]);
});

describe("a mode change that fails", () => {
  for (const [lang, says] of [["en", "Mode was not changed: the host is down."], ["id", "Mode tidak diubah: the host is down."]] as const) {
    test(`says what did not change, both ways it is asked (${lang})`, async () => {
      setCurrentLang(lang);
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const posts = held();
        const h = mount((id) => useModePick(id, "default"));
        await h.show("a");
        const typed = h.seen().set("plan");
        await settle();
        await posts.shift()!(409, { error: "the host is down." });
        expect(await typed).toEqual({ ok: false, why: says });
        expect(h.seen().error).toBeNull();
        h.seen().change("plan");
        await settle();
        await posts.shift()!(409, { error: "the host is down" });
        expect(h.seen().error).toBe(says);
      } finally { warn.mockRestore(); setCurrentLang("en"); }
    });
  }
});

describe("a model pick that fails", () => {
  const none = { error: null, clearError: () => {} };
  const strip = (smart: SessionSmart) => pickErrors(none, none, smart);

  test("is told in the box's words until dismissed, and a later good pick clears it", async () => {
    const posts = held();
    const h = mount(useSessionSmart);
    await h.show("a");
    const pick = async (status: number, body: unknown) => {
      h.seen().onModel("haiku");
      await settle();
      await posts.shift()!(status, body);
    };
    await pick(409, { error: "x" });
    expect(strip(h.seen()).modeError).toBe("Model was not changed: x");
    strip(h.seen()).onDismissModeError();
    await settle();
    expect(strip(h.seen()).modeError).toBeNull();
    await pick(409, { error: "x" });
    await pick(200, {});
    expect(strip(h.seen()).modeError).toBeNull();
  });
});
