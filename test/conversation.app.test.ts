import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { attachChat, bindCentral, bindConversation, getAppConversation, pauseConversation, resetAppConversation, resumeConversation, sendsNow, setPopOut, startConversation, stopConversation, targetOf } from "../src/web/lib/conversation.app.ts";
import { ConversationButton, sendsNow as buttonSendsNow } from "../src/web/components/conversation.button.tsx";
import { CONV_SAY } from "../src/web/lib/conversation.vad.ts";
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

  test("a chat's button shows the shared state; another chat's button shows it off", async () => {
    attachChat(M, { send: () => undefined, working: () => false });
    startConversation();
    await advance(0);
    const render = (managerId: string) => renderToStaticMarkup(createElement(ConversationButton, { managerId, working: false, send: () => undefined }));
    expect(render(M)).toContain('aria-pressed="true"');
    expect(render("other")).toContain('aria-pressed="false"');
    stopConversation();
    await advance(0);
  });
});

test("a hidden tab still ends it, unless the companion's pop-out window is open", async () => {
  const on: Record<string, () => void> = {};
  const doc = { visibilityState: "visible", addEventListener: (k: string, f: () => void) => { on[k] = f; }, removeEventListener: (k: string) => { delete on[k]; } };
  const had = g.document;
  g.document = doc;
  Object.assign(g.window as object, { addEventListener: () => undefined, removeEventListener: () => undefined });
  try {
    bindConversation(M);
    startConversation();
    await advance(0);
    setPopOut(true);
    doc.visibilityState = "hidden";
    on.visibilitychange!();
    expect(getAppConversation().state).not.toBe("off");
    setPopOut(false);
    on.visibilitychange!();
    expect(getAppConversation().state).toBe("off");
    expect(getAppConversation().note?.text).toBe(CONV_SAY.hidden);
    expect(on.visibilitychange).toBeUndefined(); // its listeners go with it
    await advance(0);
  } finally { g.document = had; }
});

test("sendsNow moved to the shared conversation and is still re-exported by the button", () => {
  expect(buttonSendsNow).toBe(sendsNow);
});
