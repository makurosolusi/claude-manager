import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { attachChat, bindCentral, bindConversation, getAppConversation, pauseConversation, resetAppConversation, resumeConversation, sendsNow, setPopOut, startConversation, stopConversation, targetOf } from "../src/web/lib/conversation.app.ts";
import { sendsNow as buttonSendsNow } from "../src/web/components/conversation.button.tsx";
import { VoiceButton } from "../src/web/components/voice.button.tsx";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { PRESS_MS } from "../src/web/lib/conversation.loop.ts";
import { CONV, CONV_SAY } from "../src/web/lib/conversation.vad.ts";
import { resetManagerRows, subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";
import { advance, clip, deliver, fx, M, openMic, speak, useConversationFakes } from "./conversation.harness.ts";

// T-857: one conversation for the whole app. It talks to the bound manager, borrows the open chat's send and `working` while that chat
// is mounted, and keeps running when the chat unmounts (a route change); sends then go straight to the host.

useConversationFakes();

const g = globalThis as Record<string, unknown>;
const posted: { url: string; body: Record<string, unknown> }[] = [];
beforeEach(() => {
  resetAppConversation();
  posted.length = 0;
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/managers/") && init?.method === "POST") {
      posted.push({ url, body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return inner(url, init);
  }) as typeof fetch;
});
// Each test ends its conversation itself: the harness puts the real fetch back before any afterEach of this file would run.
afterEach(() => expect(getAppConversation().state).toBe("off"));

describe("binding", () => {
  test("bindConversation names the manager a start talks to; a running conversation keeps its own until it ends", async () => {
    expect(targetOf()).toBeNull();
    startConversation(); // nothing bound: nothing starts
    expect(getAppConversation().state).toBe("off");
    bindConversation(M);
    expect(targetOf()).toBe(M);
    startConversation();
    await advance(0);
    expect(getAppConversation()).toMatchObject({ activeId: M, state: "listening" });
    bindConversation("central-1"); // e.g. the Central manager, bound later
    expect(getAppConversation().boundId).toBe("central-1");
    expect(targetOf()).toBe(M); // the running one is not switched mid-talk
    stopConversation();
    expect(getAppConversation().state).toBe("off");
    expect(getAppConversation().note?.text).toBe(CONV_SAY.stopped);
    expect(targetOf()).toBe("central-1");
  });

  test("an open chat binds itself; starting with another manager ends the first conversation", async () => {
    attachChat("m-a", { send: () => undefined, working: () => false });
    expect(targetOf()).toBe("m-a");
    startConversation();
    await advance(0);
    startConversation("m-b");
    await advance(0);
    expect(getAppConversation()).toMatchObject({ activeId: "m-b", state: "listening" });
    expect(fx.contexts[0]!.closed).toBe(true);
    stopConversation();
    await advance(0);
  });
});

describe("Central", () => {
  test("Central comes before the open chat for the companion; the chat's own button still talks to that chat", async () => {
    bindConversation(M);
    bindCentral("central-1");
    expect(targetOf()).toBe("central-1");
    startConversation(); // the companion's start
    await advance(0);
    expect(getAppConversation().activeId).toBe("central-1");
    startConversation(M); // the chat page's button names its chat
    await advance(0);
    expect(getAppConversation().activeId).toBe(M);
    stopConversation();
    await advance(0);
    bindCentral(null); // no Central on this host: the open chat
    expect(targetOf()).toBe(M);
  });
});

describe("pause control", () => {
  test("Pause stops sending without ending the talk; Resume listens again", async () => {
    const lent: string[] = [];
    attachChat(M, { send: async (t) => { lent.push(t); return true; }, working: () => false });
    startConversation();
    await advance(0);
    expect(getAppConversation().state).toBe("listening");
    pauseConversation();
    await advance(200); // the pause cue
    expect(getAppConversation().state).toBe("paused");
    expect(openMic()).not.toBeNull(); // still listening for "manager lanjut"
    await speak(); // a long turn while paused: dropped, not sent
    expect(lent).toEqual([]);
    resumeConversation();
    await advance(200);
    expect(getAppConversation().state).toBe("listening");
    await speak();
    expect(lent).toEqual(["hello there"]);
    stopConversation();
    await advance(0);
  });

  test("Pause while the reply plays: the next turn is a paused one", async () => {
    attachChat(M, { send: async () => true, working: () => false });
    startConversation();
    await advance(0);
    await speak();
    expect(deliver(clip("c1", M))).toBe(true);
    await advance(0);
    expect(getAppConversation().state).toBe("speaking");
    pauseConversation();
    expect(getAppConversation().state).toBe("speaking"); // the reply finishes first
    fx.sources[0]!.onended!();
    await advance(1000);
    expect(getAppConversation().state).toBe("paused");
    stopConversation();
    await advance(0);
  });
});

describe("surviving a route change", () => {
  test("the chat lends its send while mounted; after it unmounts the conversation runs on and sends to the host", async () => {
    const lent: string[] = [];
    const detach = attachChat(M, { send: async (t) => { lent.push(t); return true; }, working: () => false });
    startConversation();
    await advance(0);
    await speak();
    expect(lent).toEqual(["hello there"]); // on the chat page: through the chat's own send
    detach(); // the owner opens another page: the chat's composer unmounts
    expect(getAppConversation().state).not.toBe("off");
    expect(openMic()).not.toBeNull(); // still listening
    fx.transcript = "and one more thing";
    await speak();
    expect(lent).toHaveLength(1);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.url).toBe(`/api/managers/${M}/messages`);
    expect(posted[0]!.body).toMatchObject({ text: "and one more thing", dictated: true });
    expect(getAppConversation().state).not.toBe("off");
    stopConversation();
    await advance(0);
  });

  test("a route change keeps the same loop and AudioContext: a reply heard on one page plays on after the chat unmounts (T-913)", async () => {
    const detach = attachChat(M, { send: async () => true, working: () => false });
    startConversation();
    await advance(0);
    await speak();
    expect(deliver(clip("c1", M))).toBe(true);
    await advance(0);
    expect(getAppConversation().state).toBe("speaking");
    const playing = fx.sources.at(-1)!;
    detach(); // the chat page's composer unmounts: useConversation's only cleanup
    attachChat("other", { send: async () => true, working: () => false }); // the next page's chat mounts
    await advance(500);
    expect(getAppConversation()).toMatchObject({ activeId: M, state: "speaking" });
    expect(playing).toMatchObject({ started: true, stopped: false }); // the same reply keeps playing
    expect(fx.contexts).toHaveLength(1); // no second loop was made
    expect(fx.contexts[0]!.closed).toBe(false);
    playing.onended?.(); // the reply ends on the new page: the same loop listens again
    await advance(CONV.POST_PLAY_MS + 100);
    expect(getAppConversation().state).toBe("listening");
    expect(fx.contexts).toHaveLength(1);
    stopConversation();
    await advance(0);
  });

  test("a chat's button shows the shared state; another chat's button shows it off", async () => {
    attachChat(M, { send: () => undefined, working: () => false });
    startConversation();
    await advance(0);
    const render = (managerId: string) => renderToStaticMarkup(createElement(VoiceButton, { managerId, canConverse: true, canSwitch: true, working: false, send: () => undefined, onText: () => undefined }));
    // On: the one button shows it and ends it with one click, the state in words beside it.
    expect(render(M)).toMatch(/<button[^>]*data-focus-skip=""[^>]*aria-label="End conversation"[^>]*aria-pressed="true"/); // a click on it is not pointing
    expect(render(M)).toMatch(/role="status"[^>]*>Listening…</);
    expect(render(M)).not.toContain('aria-label="Talk"');
    expect(render("other")).toMatch(/<button[^>]*data-focus-skip=""[^>]*data-talk="idle"[^>]*aria-label="Talk"[^>]*aria-pressed="false"/);
    expect(render("other")).not.toContain("End conversation");
    closeManagersSocket(); // the render opened it
    stopConversation();
    await advance(0);
  });
});

/** A fake page whose listeners the test fires (several per event, like the real one); the test sets `visibilityState`. */
async function withPage(fn: (p: { doc: { visibilityState: string }; fire: (k: string) => void; count: (k: string) => number }) => Promise<void>): Promise<void> {
  const on: Record<string, Set<(e: Event) => void>> = {};
  const doc = { visibilityState: "visible", addEventListener: (k: string, f: (e: Event) => void) => { (on[k] ??= new Set()).add(f); }, removeEventListener: (k: string, f: (e: Event) => void) => { on[k]?.delete(f); } };
  const fire = (k: string) => { for (const f of [...(on[k] ?? [])]) f({ type: k } as Event); };
  const had = g.document;
  g.document = doc;
  Object.assign(g.window as object, { addEventListener: () => undefined, removeEventListener: () => undefined });
  try { await fn({ doc, fire, count: (k) => on[k]?.size ?? 0 }); } finally { g.document = had; }
}

describe("a hidden tab (T-913)", () => {
  test("by default it keeps playing the reply and listening", async () => {
    await withPage(async ({ doc, fire }) => {
      bindConversation(M);
      startConversation();
      await advance(0);
      doc.visibilityState = "hidden";
      fire("visibilitychange");
      await advance(0);
      expect(getAppConversation().state).toBe("listening");
      expect(openMic()).not.toBeNull(); // still listening in the background
      await speak();
      expect(posted).toHaveLength(1); // a turn spoken in the hidden tab is sent
      expect(deliver(clip("c1", M))).toBe(true);
      await advance(0);
      expect(getAppConversation().state).toBe("speaking");
      fire("visibilitychange"); // hidden again while the reply plays
      await advance(500);
      expect(getAppConversation().state).toBe("speaking");
      expect(fx.sources.at(-1)).toMatchObject({ started: true, stopped: false });
      expect(fx.contexts).toHaveLength(1);
      expect(fx.contexts[0]!.closed).toBe(false);
      stopConversation();
      await advance(0);
    });
  });

  test("with \"End conversation when I leave the tab\" on it ends, unless the companion's pop-out window is open", async () => {
    fx.settings.push({ key: "speech.endOnLeave", value: true });
    await withPage(async ({ doc, fire, count }) => {
      bindConversation(M);
      startConversation();
      await advance(0);
      setPopOut(true);
      doc.visibilityState = "hidden";
      fire("visibilitychange");
      await advance(0);
      expect(getAppConversation().state).not.toBe("off");
      setPopOut(false);
      fire("visibilitychange");
      await advance(0);
      expect(getAppConversation().state).toBe("off");
      expect(getAppConversation().note?.text).toBe(CONV_SAY.hidden);
      expect(count("visibilitychange")).toBe(0); // the app's and the loop's listeners go with it
      expect(count("resume")).toBe(0);
    });
  });

  test("shown again before the setting was read: it does not end", async () => {
    fx.settings.push({ key: "speech.endOnLeave", value: true });
    await withPage(async ({ doc, fire }) => {
      bindConversation(M);
      startConversation();
      await advance(0);
      doc.visibilityState = "hidden";
      fire("visibilitychange");
      doc.visibilityState = "visible"; // back before the answer came
      await advance(0);
      expect(getAppConversation().state).toBe("listening");
      stopConversation();
      await advance(0);
    });
  });

  test("back from a frozen page: the audio resumes and the frozen time is not the owner's quiet", async () => {
    await withPage(async ({ fire }) => {
      bindConversation(M);
      startConversation();
      await advance(0);
      const ctx = fx.contexts[0]! as unknown as { state: string; resume: () => Promise<void> };
      let resumed = 0;
      ctx.state = "suspended";
      ctx.resume = async () => { resumed++; };
      await advance(CONV.IDLE_END_MS - 20_000);
      fire("resume");
      expect(resumed).toBe(1);
      await advance(30_000); // past IDLE_END_MS since the start, but not since the resume
      expect(getAppConversation().state).toBe("listening");
      stopConversation();
      await advance(0);
    });
  });
});

test("the bound manager's call name makes words his; without its row they are judged (T-2469)", async () => {
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: unknown, init?: RequestInit) =>
    String(input) === "/api/quick" ? new Response(JSON.stringify({ kind: "hold", mac: "" })) : inner(input as string, init)) as typeof fetch;
  const doc = { visibilityState: "hidden", addEventListener() {}, removeEventListener() {} } as never;
  const timers = { setTimeout: () => 0, clearTimeout() {} } as never;
  const sent: string[] = [];
  const detach = attachChat(M, { send: async (t) => { sent.push(t); return true; }, working: () => false });
  fx.transcript = "Amel, buka laporan";
  for (const [id, words] of [["other", 0], [M, 1]] as const) {
    resetManagerRows();
    const off = subscribeManagerRows({ on: () => () => {} } as never, () => {}, { fetchRows: async () => [{ id, callName: "Amel", status: "idle" }] as never, doc, timers });
    startConversation(M);
    await advance(0);
    await advance(PRESS_MS + 1_000);
    await speak();
    expect(sent).toHaveLength(words);
    stopConversation();
    await advance(0);
    off();
  }
  detach();
  resetManagerRows();
});

test("sendsNow moved to the shared conversation and is still re-exported by the button", () => {
  expect(buttonSendsNow).toBe(sendsNow);
});
