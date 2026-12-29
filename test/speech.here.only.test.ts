import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runConfig } from "../src/commands/config.command.ts";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { findSetting } from "../src/control/config.settings.ts";
import { LOCAL_BASE } from "../src/speech/local/local.here.ts";
import type { LocalFiles } from "../src/speech/local/local.ready.ts";
import { hereFirst, speechSettings } from "../src/speech/speech.config.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { providerKey } from "../src/speech/speech.keys.ts";
import { SAY, transcribe } from "../src/speech/speech.listen.ts";
import { liveChosen, liveSource, onlyHere } from "../src/speech/speech.live.config.ts";
import { speakChain } from "../src/speech/speech.speak.ts";
import type { SpeechProviderId, UsageRow } from "../src/speech/speech.types.ts";
import { useTempHome } from "./test.home.ts";

// "This computer" saved as the first choice: nothing is sent anywhere else. Every request of every provider ends in `net`.
useTempHome();

const OTHERS = { openrouter: "http://127.0.0.1:9/or", openai: "http://127.0.0.1:9/oa", server: "http://127.0.0.1:9/own" };
const SAVED: Record<string, string> = { "speech-key-openrouter": "o".repeat(24), "speech-key-openai": "a".repeat(24) }; // test-only
const MAC = new Uint8Array([7]);
const missing: LocalFiles = { here: () => false, fetch: () => undefined, state: () => ({ state: "fetching", done: 0, total: 1 }) };

let outside: string[];
let keysRead: string[];
let engineStatus: number;

const net = (async (url: string, init: RequestInit = {}) => {
  if (!url.startsWith(LOCAL_BASE)) outside.push(url);
  else if (init.method === "POST" && engineStatus !== 200) return new Response("no", { status: engineStatus });
  if (init.method !== "POST") return Response.json({ data: [] });
  return init.body instanceof FormData ? Response.json({ text: "halo", duration: 1 }) : new Response(new Uint8Array([1]));
}) as unknown as typeof fetch;

const read = async (name: string) => (keysRead.push(name), SAVED[name] ?? null);
const keysOf = async (order: SpeechProviderId[], c: Config) => new Map(await Promise.all(order.map(async (id) => [id, await providerKey(id, c, read)] as const)));
const chosen = (auto: boolean) =>
  ({ speech: { auto, primary: { listen: "local", speak: "local" }, listen: ["openrouter", "openai", "local"], speak: ["openrouter", "openai", "local"] } }) as unknown as Config;

async function hear(c: Config, files: LocalFiles) {
  const order = speechSettings(c, () => undefined).listen;
  const keys = await keysOf(order, c);
  return transcribe(new Uint8Array([1]), "audio/ogg", { seconds: 4 }, {
    order, key: (id) => keys.get(id) ?? null, lang: "id", health: new SpeechHealth(), files, base: OTHERS, fetch: net,
    model: async (id) => (id === "local" ? { model: "tinyasr-id-ms", price: null, lang: "id" } : { model: "whisper", price: null }),
  });
}

beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  outside = [];
  keysRead = [];
  engineStatus = 503;
});
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

const saved = (speech: object = {}) => ({ speech, ownerLanguage: "Indonesian" }) as unknown as Config;
const there: LocalFiles = { ...missing, here: () => true };
/** Listens with a working engine; the keys are the ones `SAVED` has, or none. */
async function working(c: Config, keyed = true, lang = "id", rows: UsageRow[] = []) {
  engineStatus = 200;
  const order = speechSettings(c, () => undefined).listen;
  const keys = keyed ? await keysOf(order, c) : new Map<SpeechProviderId, string | null>([["local", "no-key"]]);
  return transcribe(new Uint8Array([1]), "audio/ogg", { seconds: 4 }, {
    order, key: (id) => keys.get(id) ?? null, lang, health: new SpeechHealth(), files: there, base: OTHERS, fetch: net, usage: (r) => void rows.push(r),
    model: async (id) => (id === "local" && lang === "fr" ? null : { model: id === "local" ? "tinyasr-id-ms" : "whisper", price: null, lang }),
  });
}

describe("nothing or another service chosen", () => {
  test("case 4: with an OpenRouter key and nothing chosen, OpenRouter is asked first and this computer is last", async () => {
    expect(speechSettings(saved(), () => undefined).listen.at(-1)).toBe("local");
    expect(await working(saved())).toMatchObject({ via: "openrouter" });
  });

  test("case 5: with nothing chosen and no key, this computer is the first one and nothing speaks of a key", async () => {
    const rows: UsageRow[] = [];
    expect(await working(saved(), false, "id", rows)).toMatchObject({ via: "local", notice: null });
    expect(rows[0]).not.toHaveProperty("fallback"); // nobody before it is missing a key
    expect(outside).toEqual([]);
  });

  test("case 6: OpenRouter chosen stays first", async () => {
    expect(speechSettings(saved({ primary: { listen: "openrouter" } }), () => undefined).listen[0]).toBe("openrouter");
    expect(await working(saved({ primary: { listen: "openrouter" } }))).toMatchObject({ via: "openrouter" });
  });
});

describe("his own order, nothing chosen", () => {
  const own = (...listen: SpeechProviderId[]) => saved({ auto: false, listen });

  test("this computer put first by hand writes, though a service has a key: nothing outside", async () => {
    expect(await working(own("local", "openrouter"))).toMatchObject({ via: "local" });
    expect(outside).toEqual([]);
  });

  test("put second, the service before it writes", async () => {
    expect(await working(own("openrouter", "local"))).toMatchObject({ via: "openrouter" });
  });

  test("put first, the live words come from it and its files count as needed early", () => {
    const c = own("local", "openrouter");
    const first = hereFirst(c, "listen", () => true);
    expect(first).toBe(true);
    expect(liveSource(c, there, first)).toBe("local");
    expect(hereFirst(own("openrouter", "local"), "listen", () => true)).toBe(false);
    expect(hereFirst(own("openrouter", "local"), "listen", () => false)).toBe(true);
  });
});

describe("this computer chosen where it cannot do it", () => {
  test("turned off or unsupported: no request outside, and another service can be picked", async () => {
    process.env.CM_LOCAL_SPEECH = "off";
    expect(speechSettings(chosen(true), () => undefined)).toMatchObject({ listen: ["local"], speak: ["local"] });
    expect(await working(chosen(true))).toMatchObject({ why: SAY.cantHere });
    expect([outside, keysRead]).toEqual([[], []]);
  });

  test("a language it does not hear: the languages it does, not a key to add", async () => {
    expect(await working(chosen(true), true, "fr")).toMatchObject({ why: SAY.langHere });
    expect(SAY.langHere).toBe("This computer only hears Indonesian, Malay, English, Spanish, Italian and Portuguese. You can pick another service in Settings › Voice, step 1.");
    expect(outside).toEqual([]);
  });

  test("live words come only from this computer, never from the browser", () => {
    expect([liveSource(chosen(true), missing), onlyHere(chosen(true), missing)]).toEqual(["local", "waiting"]);
    expect([liveSource(chosen(true), there), onlyHere(chosen(true), there)]).toEqual(["local", "ready"]);
    // Nothing chosen and a service first: the words stay with the browser.
    expect(liveSource(saved(), there, false)).toBe("browser");
  });
});

describe("this computer chosen with another live writer saved", () => {
  for (const live of ["browser", "openai", "server"] as const) {
    test(`${live}: this computer writes while it listens, or nobody until it can`, () => {
      const c = saved({ primary: { listen: "local" }, live });
      expect([liveChosen(c), liveSource(c, there), onlyHere(c, there)]).toEqual(["local", "local", "ready"]);
      expect([liveSource(c, missing), onlyHere(c, missing)]).toEqual(["local", "waiting"]);
    });

    test(`${live}: counts again once another service listens, or with nothing chosen`, () => {
      for (const primary of [{ listen: "openrouter" }, {}]) {
        const c = saved({ primary, live });
        expect([liveChosen(c), liveSource(c, there), onlyHere(c, there)]).toEqual([live, live, undefined]);
      }
    });
  }

  test("choosing it by `config set`, then another service: speech.live in the file is never changed", async () => {
    const set = (key: string, value: string) => runConfig(["set", key, value], { out: () => {}, env: {} });
    expect(await set("speech.live", "openai")).toBe(0);
    expect(await set("speech.primary.listen", "local")).toBe(0);
    let c = await loadConfig();
    expect([liveSource(c, there), findSetting("speech.live")!.get(c)]).toEqual(["local", "local"]);
    expect((c.speech as { live?: string }).live).toBe("openai");
    expect(await set("speech.primary.listen", "openrouter")).toBe(0);
    c = await loadConfig();
    expect([liveSource(c, there), findSetting("speech.live")!.get(c)]).toEqual(["openai", "openai"]);
  });
});

describe.each([["Automatic", true], ["My order", false]])("this computer chosen, %s", (_name, auto) => {
  test("dictation while the files are missing: no request outside, the files are on their way", async () => {
    expect(await hear(chosen(auto), missing)).toMatchObject({ why: expect.stringContaining("This computer is fetching its listening files"), filesComing: true });
    expect([outside, keysRead]).toEqual([[], []]);
  });

  test("dictation with a failing engine: no request outside, the failure is told", async () => {
    engineStatus = 500;
    expect(await hear(chosen(auto), { ...missing, here: () => true })).toMatchObject({ why: "Listening is not answering right now; try again or type it." });
    expect([outside, keysRead]).toEqual([[], []]);
  });

  test("speaking while the files are missing: the Mac's voice, no request outside", async () => {
    const c = chosen(auto);
    const chain = speakChain({
      order: () => speechSettings(c, () => undefined).speak, key: (id) => providerKey(id, c, read), base: OTHERS, health: new SpeechHealth(), files: missing,
      builtIn: { speak: async () => MAC, lacks: async () => false }, pick: async () => ({ model: "m", voice: "F1" }),
    });
    expect([...(await chain.speak({ baseUrl: "", model: "", voice: "F1", lang: "id", token: "" }, "Halo.", { fetch: net }))]).toEqual([...MAC]);
    expect([outside, keysRead]).toEqual([[], []]);
  });
});
