import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { attachChat, bindCentral, bindConversation, getAppConversation, pauseConversation, resetAppConversation, resumeConversation, sendsNow, setPopOut, startConversation, stopConversation, targetOf } from "../src/web/lib/conversation.app.ts";
import { sendsNow as buttonSendsNow } from "../src/web/components/conversation.button.tsx";
import { VoiceButton } from "../src/web/components/voice.button.tsx";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { PRESS_MS } from "../src/web/lib/conversation.loop.ts";
import { CONV, CONV_SAY } from "../src/web/lib/conversation.vad.ts";
import { BARGE } from "../src/web/lib/conversation.bargein.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { resetManagerRows,subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";
import { setOverrides, setRecording } from "../src/web/lib/shortcuts.keys.ts";
import { loadVad, resetVad } from "../src/web/lib/vad.silero.ts";
import { offerVoice } from "../src/web/lib/voice.keys.ts";
import { resetSpeechStop } from "../src/web/lib/voice.stop.ts";
import { advance, clip, Ctx, deliver, fx, LOUD, M, openMic, QUIET, recordTones, setup, speak, useConversationFakes, withKeys } from "./conversation.harness.ts";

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

describe("from the keyboard (T-2504)", () => {
  const V = { key: "√", code: "KeyV", altKey: true };
  const TALK = { ...V, shiftKey: true };
  type Keys = Parameters<Parameters<typeof withKeys>[0]>[0];
  const tap = (k: Keys, e: object) => { const took = k.down(e); k.up(e); return took; };
  const app = () => getAppConversation();
  const noMic = { press: () => false, release() {}, running: () => false };

  /** A running talk with M in which every sentence that is judged is held, after the first 10 s (they are his without a judge). */
  async function talking(fn: (k: Keys, sent: string[]) => Promise<void>): Promise<void> {
    const inner = g.fetch as typeof fetch;
    g.fetch = (async (input: unknown, init?: RequestInit) =>
      String(input) === "/api/quick" ? new Response(JSON.stringify({ kind: "hold", mac: "" })) : inner(input as string, init)) as typeof fetch;
    const sent: string[] = [];
    const detach = attachChat(M, { send: async (t) => { sent.push(t); return true; }, working: () => false });
    await withKeys(async (k) => {
      startConversation();
      await advance(0); // the microphone opens
      await advance(PRESS_MS + 1_000);
      await fn(k, sent);
    });
    detach();
  }
  /** He speaks for `ms`; the turn stays open. */
  const voice = async (text: string, ms = 1_000) => { fx.transcript = text; fx.level = LOUD; await advance(ms); fx.level = QUIET; };
  const say = async (text: string) => { fx.transcript = text; await speak(); await advance(500); };
  /** A reply is spoken; returns its sound. */
  async function reply(id: string, text = "reply") {
    expect(deliver({ ...clip(id, M), text })).toBe(true);
    await advance(100);
    expect(app().state).toBe("speaking");
    return fx.sources.at(-1)!;
  }

  test("the talk key starts, pauses and goes on with the manager of the message box; its repeats do nothing", async () => {
    bindConversation("other");
    const off = offerVoice({ root: () => null, managerId: M, dictate: noMic });
    await withKeys(async (k) => {
      expect(k.down(TALK)).toBe(true);
      expect(k.down({ ...TALK, repeat: true })).toBe(true);
      k.up(TALK);
      await advance(200);
      expect(app()).toMatchObject({ activeId: M, state: "listening" });
      tap(k, TALK);
      await advance(200);
      expect(app().state).toBe("paused");
      tap(k, TALK);
      await advance(200);
      expect(app()).toMatchObject({ activeId: M, state: "listening" });
      off(); // now another manager's page is open: his talk is paused, not started anew
      const other = offerVoice({ root: () => null, managerId: "other", dictate: noMic });
      tap(k, TALK);
      await advance(200);
      expect(app()).toMatchObject({ activeId: M, state: "paused" });
      expect(fx.contexts).toHaveLength(1);
      other();
    });
  });

  test("paused while a reply speaks and pressed again: it goes on after the reply", () => talking(async (k) => {
    const sound = await reply("c1");
    tap(k, TALK);
    tap(k, TALK);
    sound.onended?.();
    await advance(1_000);
    expect(app().state).toBe("listening");
  }));

  test("without a message box the talk is with Central, else with the last chat's manager; with neither the key is left alone", async () => {
    await withKeys(async (k) => {
      expect(tap(k, TALK)).toBe(false);
      bindConversation(M);
      expect(tap(k, TALK)).toBe(true);
      await advance(0);
      expect(app().activeId).toBe(M);
      stopConversation();
      bindCentral("central-1");
      tap(k, TALK);
      await advance(0);
      expect(app()).toMatchObject({ activeId: "central-1", state: "listening" });
      bindCentral(null);
    });
  });

  test("while dictation records or writes down, the talk key and the replies key change nothing", async () => {
    let busy = true, switched = 0;
    const off = offerVoice({ root: () => null, managerId: M, dictate: noMic, busy: () => busy, replies: () => { switched++; } });
    await withKeys(async (k) => {
      expect(tap(k, TALK)).toBe(true); // and types nothing
      tap(k, { key: "Í", code: "KeyS", altKey: true, shiftKey: true });
      await advance(0);
      expect([app().state, fx.streams.length, switched]).toEqual(["off", 0, 0]);
      busy = false;
      tap(k, { key: "Í", code: "KeyS", altKey: true, shiftKey: true });
      expect(switched).toBe(1);
      tap(k, TALK);
      await advance(0);
      expect(app().state).toBe("listening");
      tap(k, { key: "Í", code: "KeyS", altKey: true, shiftKey: true });
      expect(switched).toBe(1); // every answer of a conversation is spoken
    });
    off();
  });

  test("held while he speaks: words that would wait are sent once, when he lets go", () => talking(async (k, sent) => {
    await say("buka laporan");
    expect(sent).toEqual([]); // judged, and held
    expect(k.down(V)).toBe(true);
    await voice("tutup laporan", 900);
    expect(k.down({ ...V, repeat: true })).toBe(true);
    k.up(V);
    await advance(100);
    expect(sent).toEqual(["tutup laporan"]);
    await advance(CONV.END_SILENCE_MS + 1_000);
    expect(sent).toHaveLength(1);
  }));

  test("pressed in the middle of a turn: all of it counts, and a pause of 4 s does not end it", () => talking(async (k, sent) => {
    await voice("buka laporan lalu tutup");
    k.down(V);
    await advance(4_000);
    expect([app().state, app().pause, sent]).toEqual(["hearing", null, []]);
    await voice("buka laporan lalu tutup", 500);
    k.up(V);
    await advance(100);
    expect(sent).toEqual(["buka laporan lalu tutup"]);
  }));

  test("the limit of a turn ends it also while the key is held, once", () => talking(async (k, sent) => {
    k.down(V);
    await voice("panjang sekali", CONV.TURN_MAX_MS);
    await advance(500);
    expect(sent).toEqual(["panjang sekali"]);
    k.up(V);
    await advance(CONV.END_SILENCE_MS + 500);
    expect(sent).toHaveLength(1);
  }));

  test("held, words equal to the end of the last reply are sent once", () => talking(async (k, sent) => {
    const words = "the report is open now";
    (await reply("c1", words)).onended?.();
    await advance(CONV.POST_PLAY_MS + 100);
    k.down(V);
    await voice(words, 900);
    k.up(V);
    await advance(100);
    expect(sent).toEqual([words]);
  }));

  test("a tap marks the next sentence, not the one after it", () => talking(async (k, sent) => {
    k.down(V);
    await advance(150);
    k.up(V);
    await say("tutup laporan");
    expect(sent).toEqual(["tutup laporan"]);
    await say("buka lagi");
    expect(sent).toEqual(["tutup laporan"]);
  }));

  test("over a reply: it stops at once and he is heard; one that comes while he holds waits", () => talking(async (k, sent) => {
    const sound = await reply("c1");
    k.down(V);
    expect(sound.stopped).toBe(true);
    await advance(100);
    const before = fx.sources.length;
    await voice("tunggu dulu", 900);
    deliver(clip("c2", M));
    await advance(20_000);
    expect([fx.sources.length, app().state]).toEqual([before, "hearing"]);
    k.up(V);
    await advance(100);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("tunggu dulu");
  }));

  test("a reply that came while he held the key and said nothing is spoken when he lets go", () => talking(async (k) => {
    k.down(V);
    await advance(500);
    const before = fx.sources.length;
    deliver(clip("c1", M));
    await advance(1_000);
    expect(fx.sources).toHaveLength(before);
    k.up(V);
    await advance(100);
    expect([fx.sources.length, app().state]).toEqual([before + 1, "speaking"]);
  }));

  test("while paused: it goes on and hears him", () => talking(async (k, sent) => {
    pauseConversation();
    await advance(200);
    expect(app().state).toBe("paused");
    k.down(V);
    await advance(200);
    await voice("sudah siap", 900);
    k.up(V);
    await advance(100);
    expect(sent).toEqual(["sudah siap"]);
    expect(app().state).not.toBe("paused");
  }));

  test("the window loses the focus while he holds: the turn ends once, and the talk listens on as before", () => talking(async (k, sent) => {
    k.down(V);
    await voice("tutup laporan", 900);
    k.blur();
    await advance(100);
    k.up(V);
    await advance(CONV.END_SILENCE_MS + 500);
    expect(sent).toEqual(["tutup laporan"]);
    await say("buka lagi"); // judged, and ended by its silence
    expect([sent.length, app().state]).toEqual([1, "adding"]); // it listens, for more to the sent words
  }));

  test("Esc stops the reply, a second one ends the talk; while a new key is typed in it does neither", () => talking(async (k) => {
    const esc = { key: "Escape", code: "Escape" };
    const sound = await reply("c1");
    setRecording(true);
    try { expect(tap(k, esc)).toBe(false); } finally { setRecording(false); }
    expect([sound.stopped, app().state]).toEqual([false, "speaking"]);
    tap(k, esc);
    await advance(500);
    expect([sound.stopped, app().state]).toEqual([true, "listening"]);
    tap(k, esc);
    expect(app().state).toBe("off");
  }));

  test("a key changed in Settings: only the new one works", async () => {
    bindConversation(M);
    setOverrides(["conversation=Alt+Shift+KeyG", "dictate=Alt+KeyG"]);
    try {
      await withKeys(async (k) => {
        expect(tap(k, TALK)).toBe(false);
        expect(app().state).toBe("off");
        expect(tap(k, { key: "˝", code: "KeyG", altKey: true, shiftKey: true })).toBe(true);
        await advance(0);
        expect(app().state).toBe("listening");
        expect([k.down(V), k.down({ key: "©", code: "KeyG", altKey: true })]).toEqual([false, true]);
        k.blur();
      });
    } finally { setOverrides([]); }
  });

  test("pressed while the words before are written down: that turn is judged as usual, the next words are his", () => talking(async (k, sent) => {
    const gate = Promise.withResolvers<void>();
    fx.transcribeGate = gate.promise;
    await say("buka laporan");
    expect(app().state).toBe("transcribing");
    k.down(V);
    await advance(100);
    gate.resolve();
    fx.transcribeGate = null;
    await advance(200);
    expect(sent).toEqual([]); // held
    await voice("tutup laporan", 900);
    k.up(V);
    await advance(100);
    expect(sent).toEqual(["tutup laporan"]);
  }));

  test("held 10 s with a pause of 4 s in it, over a TV, and no look finds his voice: one message, sent when he lets go", async () => {
    // Made-up prints as directions, and a voice detector the test drives; nothing here comes from a person.
    const HIS = [1, 0, 0], TV = [0, 1, 0];
    const nodes: { port: { onmessage: ((e: { data: Float32Array }) => void) | null } }[] = [];
    const ctx = Ctx.prototype as unknown as Record<string, unknown>;
    const decode = ctx.decodeAudioData;
    let heard = HIS;
    g.AudioWorkletNode = class { port = { onmessage: null, postMessage() {} }; constructor() { nodes.push(this); } connect() {} disconnect() {} };
    Object.assign(ctx, { audioWorklet: { addModule: async () => {} }, createGain: () => ({ gain: { value: 1 }, connect() {} }),
      decodeAudioData: async () => ({ duration: 120, sampleRate: 100, getChannelData: () => new Float32Array(12_000) }) });
    Object.defineProperty(ctx, "currentTime", { configurable: true, get: () => fx.now / 1000 });
    fx.voice = () => ({ print: heard, seconds: 2 });
    resetVad();
    const frame = (p: number) => nodes.at(-1)?.port.onmessage?.({ data: new Float32Array([p]) });
    /** `ms` of sound that is a voice with chance `p`. */
    const sound = async (ms: number, p: number) => {
      fx.level = p > 0.5 ? LOUD : QUIET;
      for (let t = 0; t < ms; t += CONV.TICK_MS) { if (t % 250 === 0) fx.recs.at(-1)?.requestData(); frame(p); await advance(CONV.TICK_MS); }
    };
    try {
      await loadVad(async () => () => ({ prob: async (f) => f[0]! }));
      await talking(async (k, sent) => {
        tap(k, V);
        fx.transcript = "buka laporan";
        await sound(2_000, 0.97);
        await sound(CONV.END_SILENCE_MS + 500, 0.02);
        expect(sent).toEqual(["buka laporan"]); // his voice is known from here on
        await advance(PRESS_MS);
        heard = TV;
        fx.transcript = "tutup laporan lalu buka yang baru";
        k.down(V);
        await sound(3_000, 0.97);
        await sound(4_000, 0.02);
        expect(deliver(clip("c1", M))).toBe(true); // nor does a waiting reply end it
        await sound(3_000, 0.97);
        expect([sent.length, app().state]).toEqual([1, "hearing"]);
        k.up(V);
        await advance(500);
        expect(sent.slice(1)).toEqual(["tutup laporan lalu buka yang baru"]);
        // Now a look hears him before he presses, and the later ones only the TV: that does not end it either.
        fx.sources.at(-1)?.onended?.();
        await advance(1_000);
        heard = HIS;
        await sound(3_000, 0.97);
        heard = TV;
        k.down(V);
        await sound(6_000, 0.97);
        expect([sent.length, app().state]).toEqual([2, "hearing"]);
        k.up(V);
        await advance(500);
        expect(sent).toHaveLength(3);
      });
    } finally {
      delete g.AudioWorkletNode;
      ctx.decodeAudioData = decode;
      for (const key of ["audioWorklet", "currentTime", "createGain"]) delete ctx[key];
      resetVad();
    }
  });

  test("tapped while the words before are written down: the tap is kept for the next words", () => talking(async (k, sent) => {
    const gate = Promise.withResolvers<void>();
    fx.transcribeGate = gate.promise;
    await say("buka laporan");
    tap(k, V);
    gate.resolve();
    fx.transcribeGate = null;
    await advance(200);
    await say("tutup laporan");
    expect(sent).toEqual(["tutup laporan"]);
  }));

  test("tapped in the middle of a turn: he speaks on, and its silence ends it", () => talking(async (k, sent) => {
    await voice("tutup laporan");
    k.down(V);
    await advance(150);
    k.up(V);
    await advance(300);
    expect([sent, app().state]).toEqual([[], "hearing"]);
    await advance(CONV.END_SILENCE_MS + 500);
    expect(sent).toEqual(["tutup laporan"]);
  }));

  test("held for longer than a press lasts before he speaks: the words are his", () => talking(async (k, sent) => {
    k.down(V);
    await advance(PRESS_MS + 1_000);
    await voice("tutup laporan", 900);
    k.up(V);
    await advance(100);
    expect(sent).toEqual(["tutup laporan"]);
  }));

  test("pressed while he already repeats the end of the last reply: sent once", () => talking(async (k, sent) => {
    const words = "the report is open now";
    (await reply("c1", words)).onended?.();
    await advance(CONV.POST_PLAY_MS + 100);
    await voice(words);
    k.down(V);
    await advance(500);
    k.up(V);
    await advance(100);
    expect(sent).toEqual([words]);
  }));

  test("a reply that came while the words before were written down waits for the held key", () => talking(async (k) => {
    const gate = Promise.withResolvers<void>();
    fx.transcribeGate = gate.promise;
    await say("buka laporan");
    k.down(V);
    const before = fx.sources.length;
    deliver(clip("c1", M));
    gate.resolve();
    fx.transcribeGate = null;
    await advance(1_000);
    expect([fx.sources.length, app().state]).toEqual([before, "listening"]);
    k.up(V);
    await advance(100);
    expect([fx.sources.length, app().state]).toEqual([before + 1, "speaking"]);
  }));

  describe("the key that ends it", () => {
    const END = { key: "Dead", code: "KeyE", altKey: true, shiftKey: true };
    const over = () => [app().state, app().note?.text, openMic()];
    const OVER = ["off", CONV_SAY.stopped, null];

    test.each([
      ["listening", async () => {}],
      ["hearing", async () => { await voice("buka laporan"); }],
      ["sending", async () => { fx.transcribeGate = new Promise(() => {}); await say("buka laporan"); }],
      ["speaking", async () => { await reply("c1"); }],
      ["paused", async () => { pauseConversation(); await advance(500); }],
    ] as const)("%s: one press ends it, as a click on End", (what, begin) => talking(async (k, sent) => {
      await begin();
      expect(app().state).toBe(what === "sending" ? "transcribing" : what);
      const sound = fx.sources.at(-1);
      expect(k.down(END)).toBe(true);
      expect(over()).toEqual(OVER);
      if (what === "speaking") expect(sound!.stopped).toBe(true);
      expect(k.down({ ...END, repeat: true })).toBe(true); // types nothing either
      k.up(END);
      await advance(CONV.END_SILENCE_MS + 1_000);
      expect([over(), sent]).toEqual([OVER, []]);
      fx.transcribeGate = null;
    }));

    test("beside the held key for the manager: his open turn is not sent", () => talking(async (k, sent) => {
      k.down(V);
      await voice("buka laporan", 900);
      expect(k.down(END)).toBe(true);
      expect(over()).toEqual(OVER);
      k.up(END);
      expect(k.down({ ...V, repeat: true })).toBe(true);
      k.up(V);
      await advance(1_000);
      expect([over(), sent, k.down({ ...V, repeat: true })]).toEqual([OVER, [], false]);
    }));

    test("with no conversation it types nothing and starts nothing; the user's own key ends one, not while keys are typed in", async () => {
      await withKeys(async (k) => {
        expect([k.down(END), k.down({ ...END, repeat: true })]).toEqual([true, true]);
        k.up(END);
        bindConversation(M);
        expect(tap(k, END)).toBe(true);
        await advance(0);
        expect([app().state, fx.streams.length]).toEqual(["off", 0]);
        startConversation();
        await advance(0);
        setRecording(true);
        try { expect(tap(k, END)).toBe(false); } finally { setRecording(false); }
        expect(app().state).toBe("listening");
        setOverrides(["endConversation=Alt+Shift+KeyX"]);
        try {
          expect(tap(k, END)).toBe(false);
          expect(app().state).toBe("listening");
          expect(tap(k, { key: "˛", code: "KeyX", altKey: true, shiftKey: true })).toBe(true);
          expect(over()).toEqual(OVER);
        } finally { setOverrides([]); }
      });
    });
  });

  test.each([["without the key", null], ["tapped", 150], ["held", 900]] as const)("a reply waits for the turn he speaks, %s: it is spoken after his words are sent", async (_how, ms) => {
    let told = 0;
    resetSpeechStop(async () => { told++; });
    await talking(async (k, sent) => {
      await voice("kirim laporan");
      const before = fx.sources.length;
      expect(deliver(clip("c1", M))).toBe(true);
      if (ms !== null) {
        k.down(V);
        await voice("kirim laporan", ms);
        k.up(V);
      }
      expect(fx.sources).toHaveLength(before);
      await advance(ms === 900 ? 500 : CONV.END_SILENCE_MS + 1_000); // held, his turn ended as he let go: the reply (1 s) is on already
      expect([sent, fx.sources.length, app().state, told]).toEqual([ms === null ? [] : ["kirim laporan"], before + 1, "speaking", 0]);
      const sound = fx.sources.at(-1)!;
      k.down(V); // spoken now: the key cuts it, and the host is told
      expect([sound.stopped, told]).toEqual([true, 1]);
      k.up(V);
    });
    resetSpeechStop();
  });

  test.each([["off", false], ["on", true]] as const)("over a reply with talk-over %s: the microphone listens at once, without a tone; Esc keeps the tone", async (_talkOver, value) => {
    fx.settings = [{ key: "speech.cues.set", value: "soft" }, { key: "speech.bargeIn", value }];
    const tones = recordTones();
    try {
      await talking(async (k) => {
        const sound = await reply("c1");
        let before = tones.at.length;
        k.down(V);
        await advance(0);
        expect([sound.stopped, tones.at.length - before, openMic() !== null, app().state]).toEqual([true, 0, true, "listening"]);
        k.up(V);
        await advance(500);
        await reply("c2");
        before = tones.at.length;
        tap(k, { key: "Escape", code: "Escape" });
        await advance(500);
        expect([tones.at.length - before, app().state]).toEqual([1, "listening"]);
      });
    } finally { tones.restore(); }
  });

  test("pressed while paused: no tone between the key and the microphone", async () => {
    const tones = recordTones();
    try {
      await talking(async (k) => {
        tap(k, TALK);
        await advance(500);
        const before = tones.at.length;
        k.down(V);
        await advance(0);
        expect([tones.at.length - before, openMic() !== null, app().state]).toEqual([0, true, "listening"]);
        k.up(V);
      });
    } finally { tones.restore(); }
  });

  test("a dialog without a chat of its own: the talk key starts nothing behind it, but pauses a talk that runs", async () => {
    const off = offerVoice({ root: () => null, managerId: M, dictate: noMic });
    const note = offerVoice({ root: () => document.activeElement, own: true, dictate: noMic });
    bindConversation(M);
    await withKeys(async (k) => {
      const page = document as unknown as { querySelectorAll: () => object[]; activeElement: object | null };
      const field = { contains: (x: unknown) => x === field };
      const dialog = { closest: () => null, contains: (x: unknown) => x === field };
      page.querySelectorAll = () => [dialog];
      for (const focus of [null, field]) { // also with the focus in a note's field inside it
        page.activeElement = focus;
        expect(tap(k, TALK)).toBe(true); // and types nothing
        await advance(0);
        expect([app().state, fx.streams.length]).toEqual(["off", 0]);
      }
      startConversation();
      await advance(200);
      tap(k, TALK);
      await advance(200);
      expect(app().state).toBe("paused");
      tap(k, TALK);
      await advance(200);
      expect(app().state).toBe("listening");
    });
    off();
    note();
  });

  test("a chat that takes no messages: the talk key starts nothing, also not with the chat before it", async () => {
    bindConversation("before");
    const off = offerVoice({ root: () => null, dictate: noMic });
    await withKeys(async (k) => {
      expect(tap(k, TALK)).toBe(true);
      await advance(0);
      expect([app().state, fx.streams.length]).toEqual(["off", 0]);
      off(); // a page with no message box
      tap(k, TALK);
      await advance(0);
      expect(app()).toMatchObject({ activeId: "before", state: "listening" });
    });
  });

  test("a talk that ended while the key was down holds nothing in the next one", async () => {
    const { c, sent } = setup();
    c.start();
    await advance(0);
    c.forMe(true);
    c.stop(null);
    c.start();
    await advance(0);
    await speak();
    expect(sent).toEqual(["hello there"]);
    c.stop(null);
  });

  describe("with live words", () => {
    /** The questions about his words, and the answer to all of them. */
    async function asked(fn: (k: Keys, sent: string[], quick: { gos: () => number; answer: (o: object) => void }, live: (text: string, ms: number) => Promise<void>) => Promise<void>): Promise<void> {
      resetLiveOptions();
      fx.liveHere = "ready";
      let gos = 0;
      const gate = Promise.withResolvers<object>();
      try {
        await talking(async (k, sent) => {
          const inner = g.fetch as typeof fetch;
          g.fetch = (async (input: unknown, init?: RequestInit) => {
            if (String(input) !== "/api/quick") return inner(input as string, init);
            if ((JSON.parse(String(init!.body)) as { do: string }).do !== "go") return Response.json({ kind: "pass", mac: "" });
            gos++;
            return Response.json(await gate.promise);
          }) as typeof fetch;
          await fn(k, sent, { gos: () => gos, answer: gate.resolve }, async (text, ms) => {
            fx.transcript = text;
            fx.level = LOUD;
            for (let t = 0; t < ms; t += 500) { fx.recs.at(-1)!.ondataavailable?.({ data: new Blob(["v"]) }); await advance(500); }
            fx.level = QUIET;
          });
        });
      } finally { resetLiveOptions(); }
    }

    test("an answer that was on its way when he pressed does not end the turn", () => asked(async (k, sent, quick, live) => {
      await live("buka Safari", 2_500);
      await advance(1_000);
      expect(quick.gos()).toBe(1);
      k.down(V);
      quick.answer({ kind: "say", mac: "" });
      await advance(2_000);
      expect([app().state, sent]).toEqual(["hearing", []]);
      k.up(V);
      await advance(500);
      expect(sent).toHaveLength(1);
    }));

    test("nothing is asked about his words while he holds the key", () => asked(async (k, sent, quick, live) => {
      k.down(V);
      await live("buka Safari", 2_500);
      await advance(3_000);
      expect([quick.gos(), app().state]).toEqual([0, "hearing"]);
      k.up(V);
      await advance(500);
      expect(sent).toEqual(["buka Safari"]);
    }));

    test("a reply waits long and his words are being judged: once he presses, the verdict does not end the turn", () => asked(async (k, sent, quick, live) => {
      await live("cerita panjang", 2_000);
      deliver(clip("c1", M));
      await live("cerita panjang", BARGE.HOLD_MAX_MS - 1_500);
      expect([quick.gos(), app().state]).toEqual([1, "hearing"]);
      k.down(V);
      quick.answer({ kind: "hold", mac: "" });
      await live("cerita panjang", 1_000);
      expect([app().state, sent]).toEqual(["hearing", []]);
      k.up(V);
      await advance(500);
      expect(sent).toHaveLength(1);
    }));
  });
});

test("sendsNow moved to the shared conversation and is still re-exported by the button", () => {
  expect(buttonSendsNow).toBe(sendsNow);
});
