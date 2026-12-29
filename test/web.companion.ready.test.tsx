import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { COMPANION_KEY, companionMode, openByReadiness, setCompanionMinimized } from "../src/web/components/companion.layer.tsx";
import { StatusPill } from "../src/web/components/companion.menu.tsx";
import { watchVoiceReady } from "../src/web/lib/companion.ready.ts";
import { balloonOf, BALLOON } from "../src/web/lib/companion.status.ts";
import { CONV_SAY } from "../src/web/lib/conversation.vad.ts";
import { resetListenCheck, type SpeechView } from "../src/web/lib/speech.client.ts";
import { hereView, KEYLESS, LISTEN_BYTES, missing, ready } from "./fixtures/speech/here.fixture.ts";

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, window: g.window };
let store = memory();
beforeEach(() => { store = memory(); g.localStorage = store; g.window = new EventTarget(); });
afterEach(() => { g.localStorage = saved.localStorage; g.window = saved.window; });

const settle = () => new Promise((r) => setTimeout(r, 0));
/** A readiness source the test changes; counts its reads. */
function source(listen: boolean, speak: boolean) {
  const s = { listen, speak, fail: false, reads: 0, load: async () => { s.reads++; if (s.fail) throw new Error("offline"); return { listenReady: s.listen, speakReady: s.speak }; } };
  return s;
}

describe("nothing chosen", () => {
  test("minimized until voice is known to be usable", () => {
    expect(companionMode()).toBe("min");
  });

  test.each([[false, false], [true, false], [false, true]])("listen %p, speak %p: stays minimized", async (listen, speak) => {
    const opened: boolean[] = [];
    const stop = watchVoiceReady((late) => opened.push(late), source(listen, speak).load);
    await settle();
    stop();
    expect(opened).toEqual([]);
  });

  test("readiness that cannot be read is unknown, not ready", async () => {
    const s = source(true, true);
    s.fail = true;
    const opened: boolean[] = [];
    const stop = watchVoiceReady((late) => opened.push(late), s.load);
    await settle();
    expect(opened).toEqual([]);
    s.fail = false;
    resetListenCheck();
    await settle();
    stop();
    expect(opened).toEqual([false]); // it did not turn true in this tab: no greeting
  });

  test("usable from the start: opens without a greeting", async () => {
    const opened: boolean[] = [];
    const stop = watchVoiceReady((late) => opened.push(late), source(true, true).load);
    await settle();
    stop();
    expect(opened).toEqual([false]);
  });

  test.each(["speech change", "window focus"])("turning usable in the open tab (%s) opens once, to be greeted", async (how) => {
    const s = source(false, false);
    const opened: boolean[] = [];
    const stop = watchVoiceReady((late) => opened.push(late), s.load);
    await settle();
    s.listen = s.speak = true;
    const change = () => (how === "window focus" ? void (g.window as EventTarget).dispatchEvent(new Event("focus")) : resetListenCheck());
    change();
    await settle();
    change();
    await settle();
    stop();
    expect(opened).toEqual([true]);
    expect(s.reads).toBe(2);
  });

  test("a stopped watch reads no more", async () => {
    const s = source(false, false);
    watchVoiceReady(() => undefined, s.load)();
    await settle();
    resetListenCheck();
    await settle();
    expect(s.reads).toBe(1);
  });
});

describe("this computer counts only with its files", () => {
  const gone = missing(LISTEN_BYTES);
  const here = ready(LISTEN_BYTES);
  /** OpenRouter has a key for both roles, the others have none. */
  const keyed = (status: "ready" | "refused"): SpeechView => ({ ...KEYLESS, listenReady: true, speakReady: true,
    providers: KEYLESS.providers.map((p) => (p.id === "openrouter" ? { ...p, keySaved: true, status, listen: 0, speak: 0 } : p)) });
  const watch = async (load: () => Promise<Pick<SpeechView, "listenReady" | "speakReady">>) => {
    const opened: boolean[] = [];
    const stop = watchVoiceReady((late) => opened.push(late), load);
    await settle();
    return { opened, stop };
  };

  test("alone without files it waits, and greets once both sets are here", async () => {
    let view = hereView(gone, gone);
    const { opened, stop } = await watch(async () => view);
    expect(opened).toEqual([]);
    view = hereView(here, here);
    resetListenCheck();
    await settle();
    stop();
    expect(opened).toEqual([true]);
  });

  test("a service with a key opens it, whatever this computer's files are", async () => {
    const { opened, stop } = await watch(async () => hereView(gone, gone, keyed("ready")));
    stop();
    expect(opened).toEqual([false]);
  });

  test("listening here but speaking missing, no key: stays minimized", async () => {
    const { opened, stop } = await watch(async () => hereView(here, gone));
    stop();
    expect(opened).toEqual([]);
  });

  test("an answer without providers goes by the two flags", async () => {
    const { opened, stop } = await watch(async () => ({ listenReady: true, speakReady: true }));
    stop();
    expect(opened).toEqual([false]);
  });

  test("a refused key does not make up for missing files", async () => {
    const { opened, stop } = await watch(async () => hereView(gone, gone, keyed("refused")));
    stop();
    expect(opened).toEqual([]);
  });
});

describe("opening by itself", () => {
  test("shows it, is not stored as the owner's choice, and happens once", () => {
    expect(openByReadiness()).toBe(true);
    expect(companionMode()).toBe("on");
    expect(store.m.has(COMPANION_KEY)).toBe(false);
    expect(openByReadiness()).toBe(false);
    expect(companionMode()).toBe("on"); // and so it stays on the next load, whatever voice does later
  });

  test.each(["on", "min", "off"])("never overrides a stored %s", (choice) => {
    store.m.set(COMPANION_KEY, choice);
    const before = companionMode();
    expect(openByReadiness()).toBe(false);
    expect(companionMode()).toBe(before);
    expect(store.m.get(COMPANION_KEY)).toBe(choice);
  });

  test("minimized by him after it opened stays minimized", () => {
    openByReadiness();
    setCompanionMinimized(true);
    expect(companionMode()).toBe("min");
  });

  test("the greeting is a silent balloon", () => {
    expect(BALLOON.ready.label).toBe("Ready, click me");
    expect(balloonOf({ state: "off", pause: null, note: null, workers: 0 })).toBeNull();
  });
});

describe("opened by hand without voice", () => {
  test.each([CONV_SAY.noKeys, CONV_SAY.noListenKey, CONV_SAY.noSpeakKey])("what is missing comes with Set up voice: %s", (text) => {
    const html = renderToStaticMarkup(<StatusPill note={{ text, href: "#/settings/voice?focus=speech-openrouter" }} />);
    expect(html).toContain('href="#/settings/voice?focus=speech-openrouter"');
    expect(html).toContain(">Set up voice</a>");
  });

  test("other notes keep their link", () => {
    const html = renderToStaticMarkup(<StatusPill note={{ text: "Spoken replies can't start: no.", href: "#/settings/voice?focus=voice-server" }} />);
    expect(html).toContain("Open Settings › Voice");
  });
});
